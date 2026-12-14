import type { ValidationLedger, ValidationRank, TrialValidation } from '@stakeframe/shared';
import type { ReplayItem } from './trial-replay.js';

export type Observation = ReplayItem & {
  name?: string;
  received?: number;
  start?: string;
  filled?: number;
  feeRate?: number;
  auditMarket?: { observed: number; event?: string; condition?: string; other?: string };
  exitQuote?: { at: number; proceeds: number; price: number };
};
const day = 86400000;
export const brDay = (time: number) => Math.floor((time - 10800000) / day);
export const brDate = (time: number) => new Date(brDay(time) * day).toISOString().slice(0, 10);
export const eventKey = (p: Observation) =>
  p.slug
    ?.trim()
    .toLowerCase()
    .replace(/-more-markets$/, '') || '';
export function ledger(): ValidationLedger {
  return {
    entries: 0,
    closed: 0,
    open: 0,
    net: 0,
    cost: 0,
    gross: 0,
    buyFees: 0,
    sellFees: 0,
    openFees: 0,
    exposure: 0,
    partial: 0,
    marked: 0,
    priced: 0,
    missing: 0,
    mismatch: 0,
    feeFree: 0,
    feeEstimated: 0,
    unlinked: 0,
    inferred: 0,
  };
}
function add(l: ValidationLedger, p: Observation, now: number) {
  l.entries++;
  if (!eventKey(p)) l.unlinked++;
  if (p.inferred) l.inferred++;
  const done = p.settled != null && p.settled <= now && Number.isFinite(p.pnl);
  if (done) l.closed++;
  else l.open++;
  if (
    !Number.isFinite(p.entryFee) ||
    !Number.isFinite(p.fees) ||
    !(p.stake > 0) ||
    p.fees! + 1e-8 < p.entryFee ||
    p.entryFee < 0 ||
    (done && !Number.isFinite(p.received))
  ) {
    l.missing++;
    return;
  }
  if (p.feeRate === 0 && p.fees === 0) l.feeFree++;
  else if (Number.isFinite(p.feeRate) && p.feeRate! > 0) l.feeEstimated++;
  if (done) {
    const gross = p.received! - p.stake;
    l.cost += p.stake + p.entryFee;
    l.gross += gross;
    l.buyFees += p.entryFee;
    l.sellFees += p.fees! - p.entryFee;
    l.net += p.pnl!;
    if (Math.abs(gross - p.fees! - p.pnl!) > 0.000001) l.mismatch++;
  } else {
    l.openFees += p.fees!;
    l.partial += p.received ?? 0;
    l.exposure += p.stake + p.entryFee;
    const q = p.exitQuote;
    if (q && Number.isFinite(q.proceeds) && q.at <= now && q.at > now - 300000) {
      l.priced++;
      l.marked += q.proceeds + (p.received ?? 0) - p.stake - p.fees!;
    }
  }
}
const increment = (m: Map<string, number>, k: string, n: number) => m.set(k, (m.get(k) ?? 0) + n);
function metrics() {
  return {
    totals: ledger(),
    wallet: '',
    name: '',
    daily: new Map<string, number>(),
    pending: new Set<string>(),
    byEvent: new Map<string, number>(),
    costs: new Map<string, number>(),
    best: 0,
    extra: 0,
    quotes: 0,
    curve: [] as [number, number][],
  };
}
type Metrics = ReturnType<typeof metrics>;
function record(m: Metrics, p: Observation, now: number) {
  add(m.totals, p, now);
  m.wallet = p.wallet;
  m.name = p.name || p.wallet;
  const key = eventKey(p);
  const date = p.start ? Date.parse(p.start) : NaN;
  const d = String(brDay(Number.isFinite(date) ? date : p.at));
  if (!p.settled || p.settled > now || p.pnl == null) {
    m.pending.add(d);
    return;
  }
  m.curve.push([p.settled, p.pnl]);
  increment(m.daily, d, p.pnl);
  if (key) {
    increment(m.byEvent, key, p.pnl);
    increment(m.costs, key, p.stake + (p.entryFee ?? 0));
  }
  m.best = Math.max(m.best, p.pnl);
  if (p.odd > 0 && p.price > 0 && p.stake > 0 && Number.isFinite(p.entryFee)) {
    m.extra += 100 * ((p.stake + p.entryFee) / (p.stake * p.odd) - p.price);
    m.quotes++;
  }
}
function measure(m: Metrics, now: number, capital: number): ValidationRank {
  let peak = 0,
    net = 0,
    drawdown = 0,
    drawdownRate = 0;
  for (const [, pnl] of m.curve.sort((a, b) => a[0] - b[0])) {
    net += pnl;
    peak = Math.max(peak, net);
    drawdown = Math.max(drawdown, peak - net);
    if (capital + peak > 0) drawdownRate = Math.max(drawdownRate, (peak - net) / (capital + peak));
  }
  const days = [...m.daily].filter(([key]) => Number(key) < brDay(now) && !m.pending.has(key));
  const cost = [...m.costs.values()].reduce((a, b) => a + b, 0);
  let hhi = 0,
    best = 0;
  // Worst case for uncertain links: put their cost in the largest cluster.
  let largest = 0;
  if (m.totals.cost > 0) {
    for (const c of m.costs.values()) {
      hhi += (c / m.totals.cost) ** 2;
      largest = Math.max(largest, c);
    }
    const unknown = Math.max(0, m.totals.cost - cost);
    hhi += (unknown ** 2 + 2 * unknown * largest) / m.totals.cost ** 2;
  }
  for (const v of m.byEvent.values()) best = Math.max(v, best);
  return {
    ...m.totals,
    wallet: m.wallet,
    name: m.name,
    days: days.length,
    events: m.costs.size,
    goodDays: days.filter(([, n]) => n > 0).length,
    drawdown,
    drawdownRate,
    diversity: cost ? Math.max(0, 1 - hhi) : 0,
    drag: m.quotes ? m.extra / m.quotes : null,
    withoutBest: m.totals.net - m.best,
    withoutEvent: m.totals.net - best,
    points: [],
    score: null,
    legacy: null,
  };
}
function percentiles(list: ValidationRank[], value: (a: ValidationRank) => number) {
  const ordered = list.map(value).sort((a, b) => a - b);
  const points = new Map<number, number>();
  for (let i = 0; i < ordered.length;) {
    let j = i + 1;
    while (j < ordered.length && ordered[i] === ordered[j]) j++;
    points.set(ordered[i]!, ordered.length === 1 ? 50 : (50 * (i + j - 1)) / (ordered.length - 1));
    i = j;
  }
  return (r: ValidationRank) => points.get(value(r))!;
}
export function classify(list: ValidationRank[]) {
  const eligible = list.filter(
    (r) => r.closed >= 20 && r.cost > 0 && !r.missing && !r.mismatch && r.net > 0,
  );
  const roi = (r: ValidationRank) => r.net / r.cost;
  const net = percentiles(eligible, (r) => r.net),
    ret = percentiles(eligible, roi),
    count = percentiles(eligible, (r) => r.closed);
  for (const r of eligible) r.legacy = net(r) * 0.4 + ret(r) * 0.35 + count(r) * 0.25;
  const complete = eligible.filter((r) => r.days > 0 && r.drag !== null && r.events > 0);
  const values = [
    percentiles(complete, roi),
    percentiles(complete, (r) => r.net),
    percentiles(complete, (r) => r.goodDays / r.days),
    percentiles(complete, (r) => r.closed),
    percentiles(complete, (r) => -r.drawdownRate),
    percentiles(complete, (r) => -r.drag!),
    percentiles(complete, (r) => r.diversity),
  ];
  const weights = [20, 20, 15, 10, 15, 10, 10];
  for (const r of complete) {
    r.points = values.map((get, i) => (get(r) * weights[i]!) / 100);
    r.score = r.points.reduce((a, b) => a + b, 0);
  }
  return list.sort(byScore('score'));
}
export const byScore = (field: 'legacy' | 'score') => (a: ValidationRank, b: ValidationRank) =>
  (b[field] ?? -1) - (a[field] ?? -1) ||
  b.net - a.net ||
  b.closed - a.closed ||
  a.wallet.localeCompare(b.wallet);

function openRisk(): TrialValidation['risk'] {
  return { atRisk: 0, offset: 0, pairs: 0, identified: 0, incomplete: 0 };
}
type Leg = { other: string; remaining: number; cost: number };
// Keep independent virtual wallets separate. A shared slug alone never offsets
// exposure. Only mutually identified outcome tokens of one binary condition do.
function accountRisk(
  p: Observation,
  now: number,
  total: TrialValidation['risk'],
  legs: Map<string, Leg>,
  group?: TrialValidation['risk'],
) {
  if (p.settled != null && p.settled <= now && Number.isFinite(p.pnl)) return 0;
  const targets = group ? [total, group] : [total];
  if (
    !(p.stake > 0) ||
    !Number.isFinite(p.entryFee) ||
    p.entryFee < 0 ||
    !Number.isFinite(p.fees) ||
    p.fees! + 1e-8 < p.entryFee ||
    !Number.isFinite(p.received ?? 0) ||
    (p.received ?? 0) < 0
  ) {
    for (const t of targets) t.incomplete++;
    return 0;
  }
  const cost = Math.max(0, p.stake + p.fees! - (p.received ?? 0));
  for (const t of targets) t.atRisk += cost;
  const m = p.auditMarket;
  if (
    !group ||
    !m ||
    !(m.observed <= now) ||
    !m.condition ||
    !m.other ||
    m.other === p.token ||
    !Number.isFinite(p.odd) ||
    !(p.odd > 0) ||
    (p.filled ?? 0) < 0 ||
    ((p.received ?? 0) > 0 && !(p.filled! > 0))
  )
    return cost;
  const remaining = p.stake * p.odd - (p.filled ?? 0);
  if (!Number.isFinite(remaining) || remaining <= 0) return cost;
  for (const t of targets) t.identified++;
  const key = JSON.stringify([p.wallet, eventKey(p), m.condition]);
  const other = legs.get(key + m.other);
  if (!other || other.other !== p.token) {
    legs.set(key + p.token, { other: m.other, remaining, cost });
    return cost;
  }
  legs.delete(key + m.other);
  const offset = Math.min(remaining, other.remaining, other.cost + cost);
  for (const t of targets) {
    t.pairs++;
    t.offset += offset;
  }
  return cost;
}
function event(label: string) {
  return {
    label,
    risk: openRisk(),
    totals: ledger(),
    wallets: new Set<string>(),
    sides: new Map<string, TrialValidation['events'][number]['top'][number]>(),
  };
}
export function riskBook(now: number, details = true, capital = 1000) {
  const totals = ledger(),
    risk = openRisk(),
    legs = new Map<string, Leg>(),
    accounts = new Map<string, Metrics>(),
    events = new Map<string, ReturnType<typeof event>>(),
    delays: number[] = [];
  function push(p: Observation) {
    const account = accounts.get(p.wallet) ?? metrics();
    accounts.set(p.wallet, account);
    record(account, p, now);
    if (!details) return;
    add(totals, p, now);
    if (p.signal > 0 && p.at >= p.signal) delays.push((p.at - p.signal) / 1000);
    const key = eventKey(p);
    if (!key) {
      accountRisk(p, now, risk, legs);
      return;
    }
    const group =
      events.get(key) ?? event(p.market.replace(/\s+-\s+(?:game|map|set)\s+\d+.*$/i, ''));
    events.set(key, group);
    add(group.totals, p, now);
    group.wallets.add(p.wallet);
    const side = group.sides.get(p.token) ?? {
      market: p.market,
      side: p.side,
      entries: 0,
      net: 0,
      open: 0,
      atRisk: 0,
    };
    side.atRisk += accountRisk(p, now, risk, legs, group.risk);
    side.entries++;
    side.net += p.pnl ?? 0;
    if (p.settled == null || p.settled > now || !Number.isFinite(p.pnl)) side.open++;
    group.sides.set(p.token, side);
  }
  const ranking = () => classify([...accounts.values()].map((m) => measure(m, now, capital)));
  function finish() {
    const all = ranking();
    delays.sort((a, b) => a - b);
    const byExposure = [...events].sort(([, a], [, b]) => b.totals.exposure - a.totals.exposure);
    const byActivity = [...events].sort(([, a], [, b]) => b.totals.entries - a.totals.entries);
    const byLoss = [...events].sort(([, a], [, b]) => a.totals.net - b.totals.net);
    return {
      totals,
      risk,
      portfolio: all,
      eligible: all.filter((r) => r.score !== null).length,
      lossByFees: all.filter((r) => !r.missing && r.gross > 0 && r.net < 0).length,
      median: delays.length
        ? (delays[Math.floor((delays.length - 1) / 2)]! + delays[Math.floor(delays.length / 2)]!) /
          2
        : null,
      delay95: delays[Math.ceil(delays.length * 0.95) - 1] ?? null,
      eventCount: events.size,
      events: [
        ...new Map([
          ...byExposure.slice(0, 12),
          ...byActivity.slice(0, 12),
          ...byLoss.slice(0, 12),
        ]),
      ].map(([key, g]) => ({
        ...g.totals,
        risk: g.risk,
        key,
        label: g.label,
        wallets: g.wallets.size,
        sides: g.sides.size,
        top: [...g.sides.values()].sort((a, b) => b.entries - a.entries).slice(0, 12),
      })),
    };
  }
  return { push, finish, ranking };
}
