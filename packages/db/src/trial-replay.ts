import type { EntryAudit, TrialDataRetry, TrialLab } from '@stakeframe/shared';

type Scenario = TrialLab['scenarios'][number];
export type ReplayItem = {
  wallet: string;
  token: string;
  market: string;
  side: string;
  category: string;
  signal: number;
  at: number;
  price: number;
  stake: number;
  odd: number;
  entryFee: number;
  settled?: number;
  pnl?: number;
  fees?: number;
  round?: number;
  slug?: string;
  league?: string;
  inferred?: boolean;
  dataRetry?: TrialDataRetry;
  lab?: EntryAudit & { snapshot?: string };
};

type Item = ReplayItem;
// Keep at most two distinct wallets per time bucket. Reads of the current
// timestamp never count as confirmation, even when several wallets tie.
export function priorExecution() {
  const tokens = new Map<string, { at: number; ties: Set<string>; prior: [string, number][] }>();
  return (p: Item) => {
    if (!p.lab || p.lab.seen > p.at) return false;
    let t = tokens.get(p.token);
    if (!t) {
      t = { at: p.at, ties: new Set(), prior: [] };
      tokens.set(p.token, t);
    }
    if (p.at > t.at) {
      const latest: [string, number][] = Array.from(t.ties, (w) => [w, t.at]);
      t.prior = [...latest, ...t.prior.filter(([w]) => !t.ties.has(w))].slice(0, 2);
      t.ties.clear();
      t.at = p.at;
    }
    if (t.ties.size < 2) t.ties.add(p.wallet);
    return t.prior.some(([w, at]) => w !== p.wallet && p.at > at && p.at - at <= 30000);
  };
}
const empty = () => ({ entries: 0, closed: 0, net: 0, cost: 0, fees: 0 });
const cost = (p: Item) => p.stake + p.entryFee;
function count(t: ReturnType<typeof empty>, p: Item) {
  t.entries++;
  t.fees += p.fees ?? p.entryFee;
  if (p.pnl !== undefined && p.settled) {
    t.closed++;
    t.cost += cost(p);
    t.net += p.pnl;
  }
}

// Replay only accepted observations in execution order. No exit is spendable
// before its settlement, even when it is already known at the time of the query.
export type ReplayPolicy = {
  allow: (p: ReplayItem, amount: number) => boolean;
  reserve: (p: ReplayItem, amount: number) => void;
  release: (p: ReplayItem, amount: number, net: number) => void;
};
export function bank(name: Scenario['name'], capital: number, policy?: ReplayPolicy) {
  const result: Scenario = {
    name,
    ...empty(),
    cash: capital,
    peak: 0,
    eventPeak: 0,
    peakEvent: null,
    drawdown: 0,
    rejectedCash: 0,
    rejectedBook: 0,
    excluded: 0,
    missing: 0,
  };
  const bought = new Set<string>(),
    depth = new Map<string, number>();
  const events = new Map<string, number>();
  const returns: { at: number; cost: number; net: number; event: string; item?: ReplayItem }[] = [];
  let exposure = 0,
    realized = 0,
    peak = 0;
  function release(until: number) {
    while (returns.length && returns.at(-1)!.at <= until) {
      const r = returns.pop()!;
      result.cash += r.cost + r.net;
      if (r.item) policy?.release(r.item, r.cost, r.net);
      exposure -= r.cost;
      if (r.event) events.set(r.event, (events.get(r.event) ?? 0) - r.cost);
      realized += r.net;
      peak = Math.max(peak, realized);
      result.drawdown = Math.max(result.drawdown, peak - realized);
    }
  }
  function visit(p: Item, prior: boolean) {
    release(p.at);
    const a = p.lab;
    if ((name === 'instant' || name === 'control') && !a) {
      result.missing++;
      return;
    }
    // Both waits disqualify an immediate fill. Exclude it before consuming
    // cash or depth, even if the first usable book already had enough size.
    if (name === 'instant' && (a?.queuedAt !== undefined || (p.dataRetry?.retries ?? 0) > 0)) {
      result.excluded++;
      return;
    }
    if (name === 'confirm' && (!prior || !a)) {
      if (a) result.excluded++;
      else result.missing++;
      return;
    }
    if ((name === 'unique' || name === 'confirm') && bought.has(p.token)) {
      result.excluded++;
      return;
    }
    if (policy && !policy.allow(p, cost(p))) {
      result.excluded++;
      return;
    }
    if (result.cash + 1e-9 < cost(p)) {
      result.rejectedCash++;
      return;
    }
    // For old rows, permit just one use of each historical token/time pair.
    const key = p.token + ':' + (a?.snapshot ?? String(p.at));
    const left = depth.get(key) ?? a?.capacity ?? 1;
    if (left < 1) {
      result.rejectedBook++;
      return;
    }
    depth.set(key, left - 1);
    policy?.reserve(p, cost(p));
    bought.add(p.token);
    count(result, p);
    result.cash -= cost(p);
    exposure += cost(p);
    result.peak = Math.max(result.peak, exposure);
    const event = p.slug ?? '';
    if (event) {
      const held = (events.get(event) ?? 0) + cost(p);
      events.set(event, held);
      if (held > result.eventPeak) {
        result.eventPeak = held;
        result.peakEvent = event;
      }
    }
    if (p.pnl !== undefined && p.settled) {
      let i = returns.length;
      while (i > 0 && returns[i - 1]!.at < p.settled) i--;
      returns.splice(i, 0, {
        at: p.settled,
        cost: cost(p),
        net: p.pnl,
        event,
        ...(policy ? { item: p } : {}),
      });
    }
    return true;
  }
  return {
    visit,
    finish() {
      release(Infinity);
      return result;
    },
  };
}

function quantile(values: number[], fraction: number) {
  if (!values.length) return null;
  const index = (values.length - 1) * fraction;
  const low = Math.floor(index);
  return values[low]! + (index - low) * (values[Math.ceil(index)]! - values[low]!);
}

export function trialReplay(from: number, until: number, capital: number, compare?: string) {
  const without = compare ? bank('pool', capital) : undefined;
  const portfolios = (['pool', 'unique', 'confirm', 'control', 'instant'] as const).map((k) =>
    bank(k, capital),
  );
  const wallets = new Set<string>(),
    latencies: number[] = [],
    rounds = new Map<number, ReturnType<typeof empty>>();
  const tokens = new Map<
    string,
    {
      row: TrialLab['concentration'][number];
      signals: { at: number; wallet: string }[];
      members: Set<string>;
    }
  >();
  const confirm = priorExecution();
  const buckets = [
    'Antes da abertura',
    'Primeiro minuto',
    'Minutos 2 a 4',
    'Último minuto',
    'Após o fim',
  ].map((label) => ({ label, ...empty(), ids: new Set<number>() }));
  const base = empty();
  const exits = { paired: 0, hold: 0, follow: 0, target: 0, actual: 0, missing: 0 };
  const delays = [5, 15, 30, 60].map((seconds) => ({
    seconds,
    due: 0,
    observed: 0,
    filled: 0,
    delta: 0,
    late: 0,
  }));
  let monitored = 0,
    prior = 0,
    drag = 0,
    priced = 0,
    volume = 0,
    fee = 0,
    btcMatched = 0;
  function push(p: Item) {
    wallets.add(p.wallet);
    count(base, p);
    volume += p.stake;
    fee += p.entryFee;
    const price = cost(p) / (p.stake * p.odd);
    if (p.price > 0 && Number.isFinite(price)) {
      drag += 100 * (price - p.price);
      priced++;
    }
    if (p.signal && p.at >= p.signal) latencies.push((p.at - p.signal) / 1000);
    let group = tokens.get(p.token);
    if (!group) {
      group = {
        row: {
          token: p.token,
          market: p.market,
          side: p.side,
          wallet: p.wallet,
          entries: 0,
          cost: 0,
          net: 0,
          closed: 0,
        },
        signals: [],
        members: new Set(),
      };
      tokens.set(p.token, group);
    }
    const { row } = group;
    row.entries++;
    row.cost += cost(p);
    row.net += p.pnl ?? 0;
    if (p.settled) row.closed++;
    group.members.add(p.wallet);
    if (p.signal) group.signals.push({ at: p.signal, wallet: p.wallet });
    const confirmation = confirm(p);
    if (confirmation) prior++;
    for (const b of portfolios) b.visit(p, confirmation);
    if (p.wallet !== compare) without?.visit(p, false);
    if (p.round) {
      if (p.inferred) btcMatched++;
      const stats = rounds.get(p.round) ?? empty();
      count(stats, p);
      rounds.set(p.round, stats);
      const t = (p.at - p.round) / 1000;
      const bucket = buckets[t < 0 ? 0 : t < 60 ? 1 : t < 240 ? 2 : t < 300 ? 3 : 4]!;
      bucket.ids.add(p.round);
      count(bucket, p);
    }
    const a = p.lab;
    if (!a) return;
    monitored++;
    for (const d of delays) {
      const target = p.at + 1000 * d.seconds;
      if (target > until) continue;
      d.due++;
      const quote = a.quotes.find((q) => q.seconds === d.seconds);
      if (!quote) continue;
      d.observed++;
      d.late += (quote.at - target) / 1000;
      if (quote.cost !== undefined) {
        d.filled++;
        d.delta += 100 * (quote.cost - price);
      }
    }
    if (
      a.holdNet !== undefined &&
      a.followNet !== undefined &&
      a.targetNet !== undefined &&
      p.pnl !== undefined &&
      !a.incomplete
    ) {
      exits.paired++;
      exits.hold += a.holdNet;
      exits.follow += a.followNet;
      exits.target += a.targetNet;
      exits.actual += p.pnl;
    } else exits.missing++;
  }
  function finish() {
    let neighbors = 0,
      crowded = 0,
      maxFollowers = 0;
    for (const { signals, row, members } of tokens.values()) {
      maxFollowers = Math.max(maxFollowers, members.size);
      if (members.size >= 50) crowded += row.entries;
      if (members.size < 2) continue;
      signals.sort((a, b) => a.at - b.at);
      // Inside a run from one wallet, only the two neighboring runs can
      // contain the closest signal from a different wallet.
      for (let i = 0; i < signals.length;) {
        let end = i + 1;
        while (end < signals.length && signals[end]!.wallet === signals[i]!.wallet) end++;
        const left = signals[i - 1]?.at ?? -Infinity;
        const right = signals[end]?.at ?? Infinity;
        for (; i < end; i++)
          if (signals[i]!.at - left <= 30000 || right - signals[i]!.at <= 30000) neighbors++;
      }
    }
    latencies.sort((a, b) => a - b);
    const complete = [...rounds.values()].filter((r) => r.entries === r.closed);
    return {
      from,
      until,
      capital,
      base,
      volume,
      fee,
      monitored,
      exits,
      btcMatched,
      btcRoundCount: rounds.size,
      btcClosed: complete.length,
      btcPositive: complete.filter((r) => r.net > 0).length,
      btcNet: complete.reduce((sum, r) => sum + r.net, 0),
      btcRounds: [...rounds]
        .sort(([a], [b]) => b - a)
        .slice(0, 24)
        .map(([start, tally]) => ({ start, ...tally })),
      ...(without ? { without: without.finish() } : {}),
      wallets: wallets.size,
      tokens: tokens.size,
      total: base.entries,
      neighbors,
      prior,
      crowded,
      maxFollowers,
      drag: priced ? drag / priced : null,
      median: quantile(latencies, 0.5),
      // Match the nearest-rank threshold in the Telegram digest.
      p90: latencies[Math.ceil(0.9 * latencies.length) - 1] ?? null,
      bitcoin: buckets.map(({ ids, ...b }) => ({ ...b, rounds: ids.size })),
      scenarios: portfolios.map((b) => b.finish()),
      delays: delays.map(({ delta, ...d }) => ({
        ...d,
        drift: d.filled ? delta / d.filled : null,
        late: d.observed ? d.late / d.observed : 0,
      })),
      concentration: [...tokens.values()]
        .map((g) => g.row)
        .sort((a, b) => b.entries - a.entries || a.token.localeCompare(b.token))
        .slice(0, 10),
    };
  }
  return { push, finish };
}
