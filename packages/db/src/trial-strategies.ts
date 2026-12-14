import {
  classifyRecommendationMarket,
  validationLimits,
  type TrialValidation,
  type TrialGroup,
} from '@stakeframe/shared';
import { bank } from './trial-replay.js';
import { brDay, eventKey, type Observation } from './trial-risk.js';

type Scenario = TrialValidation['scenarios'][number];
export function simulate(
  name: string,
  capital: number,
  members: Set<string> | undefined,
  limits: number[] = [],
  category = '',
) {
  const held = new Map<string, number>(),
    outcomes = new Map<string, number>(),
    active = new Set<string>(),
    events = new Set<string>();
  const causes = validationLimits.map(() => 0);
  const keys = (p: Observation) => [
    'e:' + eventKey(p),
    's:' + p.token,
    'w:' + p.wallet,
    'c:' + p.category,
    'total',
  ];
  const periods = (at: number) => ['d:' + brDay(at), 'w:' + Math.floor((brDay(at) + 3) / 7)];
  let positions = 0;
  const move = (p: Observation, amount: number) => {
    positions += amount > 0 ? 1 : -1;
    for (const k of keys(p)) held.set(k, (held.get(k) ?? 0) + amount);
    if (p.league) held.set('l:' + p.league, (held.get('l:' + p.league) ?? 0) + amount);
  };
  const observations = new Map<string, { latest: number; earlier?: number }>();
  const b = bank(
    name === 'selection' ? 'unique' : name === 'confirm' ? 'confirm' : 'pool',
    capital,
    {
      allow(p, amount) {
        const values = keys(p).map((k) => (held.get(k) ?? 0) + amount);
        values.push(...periods(p.at).map((k) => -(outcomes.get(k) ?? 0)));
        values.push((held.get('l:' + p.league) ?? 0) + amount, positions + 1);
        const blocked = values.findIndex(
          (v, i) =>
            limits[i]! > 0 && (i !== 5 && i !== 6 ? v > limits[i]! + 1e-8 : v >= limits[i]! - 1e-8),
        );
        if (blocked >= 0) {
          causes[blocked]!++;
          return false;
        }
        return true;
      },
      reserve(p, amount) {
        move(p, amount);
        active.add(p.wallet);
        events.add(eventKey(p));
      },
      release(p, amount, net) {
        move(p, -amount);
        for (const k of periods(p.settled!)) outcomes.set(k, (outcomes.get(k) ?? 0) + net);
      },
    },
  );
  let missing = 0,
    filtered = 0;
  function push(p: Observation) {
    if (members && !members.has(p.wallet)) return;
    if (category && p.category !== category) return;
    if (
      !Number.isFinite(p.entryFee) ||
      !(p.stake > 0) ||
      !Number.isFinite(p.fees) ||
      (limits[7] && !p.league) ||
      ((name === 'event' || limits[0]) && !eventKey(p))
    ) {
      missing++;
      return;
    }
    if (name === 'event' && events.has(eventKey(p))) {
      filtered++;
      return;
    }
    if (name === 'btc') {
      if (!p.round) {
        missing++;
        return;
      }
      if (p.at >= p.round + 300000) {
        filtered++;
        return;
      }
    }
    if (name === 'near') {
      const t = Date.parse(p.start ?? '');
      if (!Number.isFinite(t)) {
        missing++;
        return;
      }
      if (t > p.at + 86400000) {
        filtered++;
        return;
      }
    }
    let confirmed = false;
    // The pick table is unique by user, wallet and token. Simultaneous fills
    // cannot confirm each other, even when ordered deterministically.
    if (name === 'confirm' && p.lab && p.lab.seen <= p.at) {
      const t = observations.get(p.token);
      const previous = t?.latest === p.at ? t.earlier : t?.latest;
      confirmed = previous !== undefined && p.at > previous && p.at - previous <= 30000;
      if (t?.latest !== p.at)
        observations.set(p.token, { latest: p.at, ...(t ? { earlier: t.latest } : {}) });
    }
    b.visit(p, confirmed);
  }
  function finish(): Scenario {
    const r = b.finish();
    return {
      name,
      members: members?.size ?? null,
      membersActive: active.size,
      entries: r.entries,
      closed: r.closed,
      net: r.net,
      cost: r.cost,
      fees: r.fees,
      cash: r.cash,
      drawdown: r.drawdown,
      peak: r.peak,
      rejectedCash: r.rejectedCash,
      rejectedBook: r.rejectedBook,
      blocked: r.excluded + filtered,
      missing: missing + r.missing,
      causes,
    };
  }
  return { push, finish };
}

export function strategies(
  capital: number,
  caps: number[],
  group: TrialGroup | undefined,
  category: string,
  roster: Map<string, string>,
) {
  const modes = [
    simulate('pool', capital, undefined),
    simulate('selection', capital, undefined),
    simulate('event', capital, undefined),
    simulate('confirm', capital, undefined),
    simulate('limits', capital, undefined, caps),
    simulate('near', capital, undefined),
    simulate('btc', capital, undefined, [], 'Bitcoin · 5 min'),
  ];
  const forward = new Map<string, TrialValidation['forward'][number]>();
  if (group) {
    const current = group.selected.slice(0, 20);
    const old = group.old.slice(0, 20);
    for (const wallet of new Set([...current, ...old])) {
      forward.set(wallet, {
        wallet,
        name: roster.get(wallet) ?? wallet,
        old: old.indexOf(wallet) + 1,
        rank: current.indexOf(wallet) + 1,
        entries: 0,
        closed: 0,
        net: 0,
        cost: 0,
      });
    }
    for (const size of [10, 20, 50])
      modes.push(simulate('top' + size, capital, new Set(group.selected.slice(0, size))));
    modes.push(
      simulate('previous', capital, new Set(old)),
      simulate('topLimits', capital, new Set(current), caps),
    );
    if (category)
      modes.push(
        simulate(
          'specialists',
          capital,
          new Set(group.specialists.find((s) => s.category === category)?.wallets ?? []),
        ),
      );
  }
  let excluded = 0;
  return {
    push(p: Observation) {
      if (group && (!(p.signal >= group.captured) || p.at < group.captured)) {
        excluded++;
        return;
      }
      if (caps[7] && p.slug)
        p.league = classifyRecommendationMarket({ eventSlug: p.slug, title: p.market }).league;
      for (const mode of modes) mode.push(p);
      const f = forward.get(p.wallet);
      if (!f) return;
      f.entries++;
      if (p.settled && p.pnl !== undefined) {
        f.closed++;
        f.net += p.pnl;
        f.cost += p.stake + (p.entryFee ?? 0);
      }
    },
    finish() {
      return { scenarios: modes.map((m) => m.finish()), forward: [...forward.values()], excluded };
    },
  };
}
