import {
  validationRules,
  type SpecialtyStats,
  type TrialSpecialties,
  type TrialQuery,
  type TrialGroup,
  type SpecialtyFamily,
} from '@stakeframe/shared';
import type { PoolClient } from 'pg';
import { brDay, eventKey, type Observation } from './trial-risk.js';
import { scanTrial, scanSpecialtySession, readTrialGroup } from './trial-validation.js';
import { simulate } from './trial-strategies.js';
import { comparable, discipline, five, unclear } from './trial-discipline.js';

function bitcoinClock() {
  const recent: NonNullable<SpecialtyStats['bitcoin']>['recent'] = [];
  const rounds = new Set<number>(),
    delays: number[] = [],
    remaining: number[] = [];
  let known = 0,
    unknown = 0,
    late = 0,
    nearEnd = 0,
    quoted = 0,
    tradable = 0;
  function median(a: number[]) {
    if (!a.length) return null;
    a.sort((x, y) => x - y);
    return (a[Math.floor((a.length - 1) / 2)]! + a[Math.floor(a.length / 2)]!) / 2000;
  }
  return {
    push(p: Observation, now: number) {
      if (!p.round) {
        unknown++;
        return;
      }
      known++;
      rounds.add(p.round);
      const left = p.round + 300000 - p.at;
      const live = p.settled == null && now < p.round + 300000;
      const q = p.exitQuote;
      const priced = !!(
        live &&
        q &&
        q.at >= p.at &&
        q.at > now - 300000 &&
        q.at <= now &&
        Number.isFinite(q.proceeds) &&
        q.proceeds > 0
      );
      const delay = p.at >= p.signal && p.signal > 0 ? (p.at - p.signal) / 1000 : null;
      recent.unshift({
        round: p.round,
        name: p.name || p.wallet,
        side: p.side || '—',
        at: p.at,
        delay,
        left: left / 1000,
        status:
          left <= 0
            ? 'Fora do prazo'
            : p.settled != null
              ? 'Encerrada'
              : !live
                ? 'Rodada encerrada'
                : priced
                  ? 'Cotada'
                  : 'Sem cotação',
      });
      if (recent.length > 5) recent.pop();
      if (left <= 0) {
        late++;
        return;
      }
      if (left <= 30000) nearEnd++;
      if (p.at >= p.signal && p.signal > 0) delays.push(p.at - p.signal);
      remaining.push(left);
      if (live) tradable++;
      if (priced) quoted++;
    },
    finish() {
      return {
        recent,
        known,
        unknown,
        late,
        nearEnd,
        quoted,
        tradable,
        rounds: rounds.size,
        secondsLeft: median(remaining),
        delay: median(delays),
      };
    },
  };
}

// Summarize real observations of simulated fills. A filter never creates a wallet or changes its cash.
function accumulator() {
  const days = new Map<number, number>(),
    pending = new Set<number>(),
    events = new Map<string, number>(),
    curve = new Map<number, number>();
  let original = true;
  let clock: ReturnType<typeof bitcoinClock> | undefined;
  let closed = 0,
    open = 0,
    cost = 0,
    fees = 0,
    net = 0,
    exposure = 0,
    unlinked = 0;
  return {
    original: () => original,
    push(p: Observation, category: string, now: number, day: number, event: string) {
      if (p.category !== category || p.inferred) original = false;
      if (!days.has(day)) days.set(day, 0);
      if (day >= brDay(now)) pending.add(day);
      if (category === five || category === unclear) (clock ??= bitcoinClock()).push(p, now);
      const amount = p.stake + p.entryFee;
      fees += p.fees ?? p.entryFee;
      if (event) events.set(event, (events.get(event) ?? 0) + amount);
      else unlinked++;
      if (p.settled != null && p.pnl != null) {
        closed++;
        net += p.pnl;
        cost += amount;
        days.set(day, days.get(day)! + p.pnl);
        curve.set(p.settled, (curve.get(p.settled) ?? 0) + p.pnl);
      } else {
        open++;
        exposure += amount;
        pending.add(day);
      }
    },
    finish(): SpecialtyStats {
      let peak = 0,
        value = 0,
        drawdown = 0,
        largest = 0,
        profitable = 0;
      for (const [, pnl] of [...curve].sort(([a], [b]) => a - b)) {
        value += pnl;
        peak = Math.max(peak, value);
        drawdown = Math.max(drawdown, peak - value);
      }
      for (const amount of events.values()) largest = Math.max(largest, amount);
      for (const [d, pnl] of days) if (!pending.has(d) && pnl > 0) profitable++;
      return {
        closed,
        open,
        net,
        cost,
        fees,
        exposure,
        days: days.size,
        pending: pending.size,
        profitable,
        drawdown,
        events: events.size,
        unlinked,
        concentration: unlinked || cost + exposure <= 0 ? null : largest / (cost + exposure),
        ...(clock ? { bitcoin: clock.finish() } : {}),
      };
    },
  };
}
type Stats = ReturnType<typeof accumulator>;
function comparison(group: TrialGroup, category: string, strict: boolean) {
  const regular = new Set(group.selected.slice(0, 20));
  // Never infer new memberships from old snapshots or fall back per category.
  const lists = group.specialistsByDiscipline ?? group.specialists;
  const chosen = new Set(lists.find((c) => c.category === category)?.wallets ?? []);
  if (!regular.size || !chosen.size) return;
  const cap = group.rules.paperCapital;
  const general = simulate('top20', cap, regular, [], '', strict),
    specialists = simulate('specialists', cap, chosen, [], '', strict);
  function result(s: typeof general) {
    const v = s.finish();
    return {
      members: v.members!,
      active: v.membersActive,
      entries: v.entries,
      closed: v.closed,
      net: v.net,
      cost: v.cost,
      fees: v.fees,
      cash: v.cash,
      drawdown: v.drawdown,
      withoutBook: v.audit!.withoutBook,
      rejected: v.rejectedBook + v.rejectedCash + v.missing,
    };
  }
  return {
    chosen,
    push(p: Observation) {
      if (!comparable(p, category)) return;
      general.push(p);
      specialists.push(p);
    },
    finish: () => ({
      general: result(general),
      specialists: result(specialists),
      common: [...chosen].filter((w) => regular.has(w)).length,
    }),
  };
}
export function specialties(query: TrialQuery, now: number, group?: TrialGroup) {
  const categories = new Map<
    string,
    { family: SpecialtyFamily; stats: Stats; duel: ReturnType<typeof comparison> }
  >();
  const wallets = new Map<string, { name: string; total: Stats; cells: Map<string, Stats> }>();
  const leagues = new Set<string>(),
    markets = new Set<string>(),
    total = accumulator();
  // Many wallets buy the same market. Keep a bounded cache within this
  // snapshot, keyed by every input used to classify a pick.
  const labels = new Map<string, ReturnType<typeof discipline>>();
  function classify(p: Observation) {
    const key = JSON.stringify([p.category, p.slug, p.market, !!p.round]);
    const saved = labels.get(key);
    if (saved) return saved;
    const result = discipline(p, !group || group.disciplineVersion === 2);
    if (labels.size >= 2048) labels.clear();
    labels.set(key, result);
    return result;
  }
  let excluded = 0;
  return {
    push(p: Observation) {
      if (group && (!(p.signal >= group.captured) || p.at < group.captured)) {
        excluded++;
        return;
      }
      const { category, family, league, market } = classify(p);
      if (query.family && family !== query.family) return;
      leagues.add(league);
      markets.add(market);
      if (
        (query.league && league !== query.league) ||
        (query.marketKind && market !== query.marketKind)
      )
        return;
      let col = categories.get(category);
      if (!col) {
        col = {
          family,
          stats: accumulator(),
          duel: group ? comparison(group, category, !!query.verified) : undefined,
        };
        categories.set(category, col);
      }
      const row = wallets.get(p.wallet) ?? {
        name: p.name || p.wallet,
        total: accumulator(),
        cells: new Map<string, Stats>(),
      };
      const cell = row.cells.get(category) ?? accumulator();
      const date = p.start ? Date.parse(p.start) : NaN;
      const day = brDay(Number.isFinite(date) ? date : p.at);
      const event = eventKey(p);
      for (const a of [total, col.stats, row.total, cell]) a.push(p, category, now, day, event);
      col.duel?.push(p);
      row.cells.set(category, cell);
      wallets.set(p.wallet, row);
    },
    finish() {
      const columns = [...categories]
        .map(([category, c]) => ({
          category,
          family: c.family,
          stats: c.stats.finish(),
          ...(c.duel ? { duel: c.duel.finish() } : {}),
        }))
        .sort(
          (a, b) =>
            b.stats.closed + b.stats.open - a.stats.closed - a.stats.open ||
            a.category.localeCompare(b.category),
        );
      const rows = [...wallets].map(([wallet, w]) => ({
        wallet,
        name: w.name,
        total: w.total.finish(),
        cells: [...w.cells].map(([category, stats]) => ({
          category,
          stats: stats.finish(),
          original: stats.original(),
          specialist: categories.get(category)?.duel?.chosen.has(wallet) ?? false,
        })),
      }));
      return {
        total: total.finish(),
        rows,
        categories: columns,
        leagues: [...leagues].sort(),
        markets: [...markets].sort(),
        excluded,
      };
    },
  };
}

export async function readSpecialties(
  client: PoolClient,
  user: string,
  query: TrialQuery,
  session: {
    snapshot: Date;
    created_at: Date;
    capital: number;
    roster_id: string;
    roster: unknown[];
    settings: unknown;
  },
): Promise<TrialSpecialties | undefined> {
  const { dates, group } = await readTrialGroup(client, user, query);
  if (query.freeze && !group) return;
  const now = session.snapshot.getTime(),
    start = group?.captured ?? session.created_at.getTime();
  const until = group ? Math.min(now + 1, start + (query.extend ? 11 : 7) * 86400000) : now + 1;
  const historical = !!group && until <= now && !query.revised;
  const board = specialties(query, historical ? until - 1 : now, group);
  // In the live matrix, use recovered metadata. For fixed cohorts never let later tags select fills.
  if (group)
    await scanTrial(
      client,
      user,
      start,
      until,
      (_, traded) => board.push(traded),
      false,
      historical,
    );
  else await scanSpecialtySession(client, user, until, board.push);
  const current = validationRules.safeParse(session.settings);
  const drift =
    !!group &&
    (!current.success ||
      JSON.stringify(current.data) !== JSON.stringify(group.rules) ||
      group.rosterId !== session.roster_id ||
      group.roster !== session.roster.length);
  return {
    start,
    now,
    until: Math.min(now, until),
    dates,
    capital: group?.rules.paperCapital ?? session.capital,
    drift,
    legacyLists: !!group && group.specialistsByDiscipline === undefined,
    ...board.finish(),
  };
}
