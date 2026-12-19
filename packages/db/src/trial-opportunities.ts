import type { PoolClient } from 'pg';
import {
  auditCauses,
  cashDecline,
  oddsDecline,
  fullLiquidity,
  expiredLiquidity,
  type OpportunityReport,
  type TrialQuery,
  type AuditFill,
  type CapitalQuote,
  type AlternativeFill,
} from '@stakeframe/shared';
import type { readCapital } from './trial-capital.js';
import { validatedRounds } from './trial-lab.js';

type Item = OpportunityReport['items'][number];
type Cause = Item['cause'];
type Quote = NonNullable<Item['quote']>;
type Limits = NonNullable<OpportunityReport['limits']>;
type Observation = {
  wallet: string;
  token: string;
  signal: number;
  market: string;
  side: string;
  category: string;
  reason: string;
  entered: boolean;
  price: number | null;
  odd: number | null;
  at: number | null;
  seen: number | null;
  attempts: number | null;
  quote: Omit<CapitalQuote, 'fills'> | null;
  alternative: AlternativeFill | null;
  test: AuditFill | null;
  payout: number | null;
  resolved: number | null;
};
function classify(reason: string): Cause {
  if (reason === cashDecline) return 'cash';
  if (reason === oddsDecline) return 'odds';
  if (
    reason === fullLiquidity ||
    reason === expiredLiquidity ||
    reason.includes('Liquidez insuficiente')
  )
    return 'liquidity';
  if (/indisponív|não confirmad|divergente|incompleta/.test(reason)) return 'data';
  if (/Prazo|encerra|vendeu|expir/.test(reason)) return 'time';
  if (/Limite|mínimo|cheia/.test(reason)) return 'limits';
  return 'other';
}
function valid(f: Quote | null, r: Observation, asOf: number): f is Quote {
  return (
    !!f &&
    Number.isFinite(f.odd) &&
    f.odd >= 1 &&
    f.stake > 0 &&
    f.fees >= 0 &&
    f.at >= r.signal &&
    f.at <= asOf &&
    f.at - r.signal < 900000 &&
    (r.resolved === null || f.at < r.resolved)
  );
}
function eligible(leader: number, fill: AuditFill, l: Limits) {
  return (
    leader >= l.min - 1e-9 &&
    leader <= l.max + 1e-9 &&
    fill.odd <= l.max + 1e-9 &&
    fill.floor + 1e-9 >= Math.max(l.min, l.drop > 0 ? leader - l.drop : 0)
  );
}
function settle(s: ReturnType<typeof empty>, f: Quote, payout: number | null) {
  if (payout === null) {
    s.pending++;
    return { net: null, state: 'pending' as const };
  }
  const cost = f.stake + f.fees;
  const net = f.stake * f.odd * payout - cost;
  const state = net > 1e-8 ? 'win' : net < -1e-8 ? 'loss' : 'flat';
  s[state]++;
  s.fees += f.fees;
  s.cost += cost;
  s.net += net;
  return { net, state } as const;
}
function empty() {
  return { win: 0, loss: 0, flat: 0, pending: 0, fees: 0, cost: 0, net: 0 };
}
function percentile(values: number[]) {
  values.sort((a, b) => a - b);
  return values[Math.ceil(values.length * 0.95) - 1] ?? null;
}
function settings(value: unknown): Limits | null {
  const r = value as { minOdd?: number; maxOdd?: number; maxOddDrop?: number } | null;
  if (!r?.minOdd || !r.maxOdd || r.maxOddDrop == null) return null;
  return { min: r.minOdd, max: r.maxOdd, drop: r.maxOddDrop };
}

// The execution ledger and official resolutions are read at the same snapshot.
// Only the first supported counterfactual for a (wallet,token) can earn a result.
// Count actual fills first even when a later filter would hide them.
export async function readOpportunities(
  client: PoolClient,
  uid: string,
  session: Parameters<typeof readCapital>[2],
  query: TrialQuery,
): Promise<OpportunityReport> {
  const asOf = session.snapshot.getTime(),
    since = asOf - 86400000;
  const base = settings(session.settings);
  const [min, max, drop] = query.auditLimits?.split(',').map(Number) ?? [];
  const limits = min != null && max != null && drop != null ? { min, max, drop } : base;
  const report: OpportunityReport = {
    asOf,
    since,
    base,
    limits,
    categories: [],
    page: query.page ?? 1,
    size: 20,
    count: 0,
    skipped: 0,
    entered: 0,
    paired: 0,
    worse: 0,
    meanDrop: null,
    seenP95: null,
    copyP95: null,
    seenCount: 0,
    copyCount: 0,
    breakdown: auditCauses.map((cause) => ({ cause, count: 0 })),
    sample: { ...empty(), copied: 0, duplicate: 0, unknown: 0 },
    scenario: { ...empty(), observed: 0, eligible: 0 },
    cycles: [],
    items: [],
  };
  const names = new Map(
    session.roster.map((m) => [m.wallet.toLowerCase(), m.userName || m.wallet]),
  );
  const wallet = query.wallet?.toLowerCase() ?? null;
  if (wallet && !names.has(wallet)) return report;
  const needle = query.search?.toLowerCase();
  const categories = new Set<string>();
  const seen: number[] = [],
    delay: number[] = [];
  let delta = 0,
    lastWallet = '',
    lastToken = '',
    copied = false,
    priced = false,
    compared = false;
  const matches: Item[] = [];
  const keep = report.page * report.size;
  const newestFirst = (a: Item, b: Item) => b.signal - a.signal;
  report.cycles = (
    await client.query<OpportunityReport['cycles'][number]>(
      `select coalesce(backup,'unknown') as backup,count(*)::int as count,
      count(*)filter(where elapsed_ms>=15000)::int slow,
      percentile_cont(.95) within group(order by elapsed_ms) p95
    from integration.polymarket_trial_cycle where user_id=$1 and sampled_at>to_timestamp($2::float8/1000)
      and sampled_at<=to_timestamp($3::float8/1000)
    group by 1 order by 1`,
      [uid, since, asOf],
    )
  ).rows;
  // The dashboard only returns one page, but its totals consume the entire cursor.
  // Plan for the full time window instead of prioritizing the first few wallets.
  await client.query('set local cursor_tuple_fraction = 1');
  await client.query(
    `declare opportunity_rows no scroll cursor for
    select p.wallet,p.token,p.signal_at::float8 signal,p.stage='entered' as entered,
      coalesce(p.detail->>'market','Mercado sem título') market,coalesce(p.detail->>'side','') side,
      case when r.slug is not null and p.detail->>'category' in ('Bitcoin','Outros mercados') then 'Bitcoin · 5 min'
        else coalesce(p.detail->>'category','Sem categoria') end category,
      coalesce(p.detail->>'reason','Motivo indisponível') ||
        case p.detail->>'marketRead'
          when 'unmatched' then ' · Consulta concluída sem mercado correspondente'
          when 'failed' then ' · Falha na consulta à Polymarket'
          else '' end reason,
      (p.detail->>'price')::float8 price,(p.detail->>'odd')::float8 odd,(p.detail->>'at')::float8 at,
      (p.detail->>'seen')::float8 seen,(p.detail->>'attempts')::int attempts,
      case when p.stage='skipped' and jsonb_typeof(p.detail->'capital')='object'
        then (p.detail->'capital') - 'fills' end quote,
      p.detail->'alternative' alternative,p.detail->'auditFill' test,
      m.payout::float8 payout,ceil(extract(epoch from m.resolved_at)*1000)::float8 resolved
    from integration.polymarket_trial_signal p ${validatedRounds}
    left join integration.trial_capital_market m on m.user_id=p.user_id and m.token=p.token
      and m.resolved_at<=to_timestamp($4::float8/1000)
    where p.user_id=$1 and ($2::text is null or p.wallet=$2)
      -- A queued order can execute up to 15 minutes after its signal.
      and p.signal_at > $3::bigint - 900000 and p.signal_at <= $4::bigint
      and ((p.stage='skipped' and p.signal_at > $3)
        or (p.stage='entered' and (p.detail->>'at')::bigint > $3
          and (p.detail->>'at')::bigint <= $4))
    order by p.wallet,p.token,p.stage='entered' desc,p.signal_at,p.signal_id`,
    [uid, wallet, since, asOf],
  );
  for (;;) {
    const batch = await client.query<Observation>('fetch forward 500 from opportunity_rows');
    for (const r of batch.rows) {
      const name = names.get(r.wallet);
      if (!name) continue;
      if (lastWallet !== r.wallet || lastToken !== r.token) {
        lastWallet = r.wallet;
        lastToken = r.token;
        copied = priced = compared = false;
      }
      if (r.entered) copied = true;
      categories.add(r.category);
      if (query.category && query.category !== r.category) continue;
      if (
        needle &&
        ![name, r.wallet, r.market, r.side].some((v) => v.toLowerCase().includes(needle))
      )
        continue;
      const leader = r.price && r.price > 0 && r.price <= 1 ? 1 / r.price : null;
      if (r.seen !== null && r.seen >= r.signal && r.seen <= asOf) seen.push(r.seen - r.signal);
      if (r.entered) {
        report.entered++;
        if (r.at !== null && r.at >= r.signal && r.at <= asOf) delay.push(r.at - r.signal);
        if (leader && r.odd && r.odd >= 1) {
          report.paired++;
          delta += leader - r.odd;
          // Compare the two displayed odds. Keep full precision for the mean and for simulations.
          if (Math.round(leader * 100 + 1e-9) > Math.round(r.odd * 100 + 1e-9)) report.worse++;
        }
        continue;
      }
      const cause = classify(r.reason);
      report.breakdown.find((row) => row.cause === cause)!.count++;
      report.skipped++;
      const alt =
        r.alternative?.cause === cause && valid(r.alternative, r, asOf) ? r.alternative : null;
      const full =
        (cause === 'liquidity' || cause === 'odds') &&
        valid(r.test, r, asOf) &&
        r.test.floor >= 1 &&
        r.test.floor <= r.test.odd + 1e-9
          ? r.test
          : null;
      const original =
        cause === 'cash' && valid(r.quote, r, asOf) && r.quote.otherLimit === false
          ? r.quote
          : null;
      const fill = original ?? alt ?? full;
      const kind = original
        ? 'capital'
        : alt?.cause === 'liquidity'
          ? 'smaller'
          : fill
            ? 'price'
            : null;
      const duplicate = priced;
      const compare = !!(full && leader && !copied && !compared && limits);
      if (fill) priced = true;
      if (compare) compared = true;
      if (query.auditCause && query.auditCause !== cause) continue;
      const sample = report.sample;
      let net: number | null = null,
        state: Item['state'];
      if (copied) {
        sample.copied++;
        state = 'copied';
      } else if (!fill) {
        sample.unknown++;
        state = 'unknown';
      } else if (duplicate) {
        sample.duplicate++;
        state = 'duplicate';
      } else {
        ({ state, net } = settle(sample, fill, r.payout));
      }
      let test: Item['test'] = null;
      if (compare && full && leader && limits) {
        const allowed = eligible(leader, full, limits);
        const s = report.scenario;
        test = { ...full, allowed };
        s.observed++;
        if (allowed) {
          s.eligible++;
          settle(s, full, r.payout);
        }
      }
      if (query.auditState && query.auditState !== state) continue;
      report.count++;
      matches.push({
        wallet: r.wallet,
        name,
        market: r.market,
        side: r.side,
        category: r.category,
        signal: r.signal,
        seen: r.seen,
        attempts: r.attempts,
        reason: r.reason,
        cause,
        leader,
        quote: fill ? { at: fill.at, stake: fill.stake, odd: fill.odd, fees: fill.fees } : null,
        kind,
        resolved: r.resolved,
        payout: r.payout,
        state,
        net,
        test,
      });
    }
    // Keep only the candidates needed for this page, while computing all totals.
    if (matches.length > keep + 1000) {
      matches.sort(newestFirst);
      matches.length = keep;
    }
    if (batch.rows.length < 500) break;
  }
  await client.query('close opportunity_rows');
  report.categories = [...categories].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  report.seenCount = seen.length;
  report.seenP95 = percentile(seen);
  report.copyCount = delay.length;
  report.copyP95 = percentile(delay);
  report.meanDrop = report.paired ? delta / report.paired : null;
  report.page = Math.min(report.page, Math.max(1, Math.ceil(report.count / report.size)));
  matches.sort(newestFirst);
  report.items = matches.slice((report.page - 1) * report.size, report.page * report.size);
  return report;
}
