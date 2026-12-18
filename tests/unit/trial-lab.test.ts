import { expect, it } from 'vitest';
import { trialReplay } from '../../packages/db/src/trial-replay.js';
import {
  entryDepth,
  observeLots,
  shadowExit,
  shadowQuote,
  startAudit,
} from '../../apps/worker/src/trial-lab.js';
import {
  closeTrial,
  tryEntry,
  type PickRow,
  type Trade,
} from '../../apps/worker/src/polymarket-trial.js';
import { trialLabSchema } from '../../packages/shared/src/trial-lab.js';
const entry = (wallet = 'alice', at = 10000, token = '1') => ({
  wallet,
  market: 'BTC',
  side: 'Up',
  token,
  at,
  signal: at - 3000,
  price: 0.5,
  odd: 2,
  stake: 5,
  entryFee: 0.1,
  fees: 0.1,
  category: 'Bitcoin · 5 min',
  lab: {
    seen: at - 2000,
    attempts: 1,
    minOdd: 1.2,
    maxOdd: 4,
    drop: 0.15,
    quotes: [],
    credits: [],
    snapshot: 'one',
    capacity: 1,
  },
});
const rules = {
  stake: 5,
  minOdd: 1.2,
  maxOdd: 4,
  maxOddDrop: 0.15,
  paperCapital: 1000,
  paperUniverse: 5,
  autoSell999: 1,
  minExitPrice: 0,
  maxExposure: 0,
  maxOpen: 0,
  telegramChatId: 0,
};
const book = {
  asset_id: '1',
  min_order_size: '1',
  asks: [{ price: '0.5', size: '20' }],
  bids: [{ price: '0.999', size: '10' }],
};
const pick = (): PickRow => ({
  ...entry(),
  name: 'Alice',
  slug: '',
  fee: { rate: 0.04, exponent: 1 },
});
it('releases funds at settlement only and keeps fees, drawdown and cash consistent', () => {
  const sim = trialReplay(0, 80000, 6);
  sim.push({ ...entry(), pnl: 4.9, settled: 30000 });
  sim.push(entry('b', 20000, '2'));
  sim.push({ ...entry('c', 31000, '3'), pnl: -5.1, settled: 40000 });
  const d = sim.finish();
  const pool = d.scenarios[0]!;
  expect(pool).toMatchObject({ entries: 2, closed: 2, rejectedCash: 1, drawdown: 5.1, peak: 5.1 });
  expect(pool.cash).toBeCloseTo(5.8);
  expect(pool.net).toBeCloseTo(-0.2);
  expect(d.drag).toBeCloseTo(1);
  expect(
    trialLabSchema.safeParse({
      ...d,
      categories: [],
      signals: { skipped: 0, entered: 3, queued: 0, repeat: 0, reasons: [] },
      gaps: 0,
    }).success,
  ).toBe(true);
});
it('does not double spend a book or use a future or simultaneous fill as confirmation', () => {
  const sim = trialReplay(0, 80000, 100);
  sim.push(entry());
  sim.push(entry('b'));
  sim.push(entry('c', 10500));
  const d = sim.finish();
  expect(d.neighbors).toBe(3);
  expect(d.prior).toBe(1);
  expect(d.scenarios[0]).toMatchObject({ entries: 1, rejectedBook: 2 });
  expect(d.scenarios[1]).toMatchObject({ entries: 1, excluded: 2 });
  expect(d.scenarios[2]).toMatchObject({ entries: 1, excluded: 2 });
  const tie = trialReplay(0, 80000, 100);
  tie.push(entry());
  tie.push(entry('b'));
  expect(tie.finish().scenarios[2]!.entries).toBe(0);
  const earlier = trialReplay(0, 80000, 100);
  earlier.push(entry());
  earlier.push(entry('b', 10500));
  earlier.push(entry('c', 10500));
  expect(earlier.finish().prior).toBe(2);
});
it('requires a different wallet for confirmation and counts distinct followers after reentry', () => {
  const alone = trialReplay(0, 90000, 1000);
  for (let i = 0; i < 51; i++) alone.push(entry('a', 10000 + i * 1000));
  expect(alone.finish()).toMatchObject({ maxFollowers: 1, neighbors: 0, prior: 0, crowded: 0 });
  const mix = trialReplay(0, 90000, 1000);
  mix.push(entry('a', 10000));
  mix.push(entry('a', 11000));
  mix.push(entry('b', 11000));
  mix.push(entry('a', 12000));
  mix.push(entry('a', 42000));
  expect(mix.finish()).toMatchObject({ maxFollowers: 2, neighbors: 4, prior: 2 });
});
it('isolates queued trades, never guesses legacy decisions and groups BTC by round', () => {
  const sim = trialReplay(0, 800000, 100);
  const first = entry(),
    { lab, ...legacy } = first;
  sim.push({ ...legacy, round: 9000 });
  sim.push({ ...entry('b', 75000, '2'), round: 9000, lab: { ...lab, queuedAt: 71000 } });
  const d = sim.finish();
  expect(d.btcRoundCount).toBe(1);
  expect(d.bitcoin.map((r) => r.entries)).toEqual([0, 1, 1, 0, 0]);
  expect(d.scenarios[3]).toMatchObject({ entries: 1, missing: 1 });
  expect(d.scenarios[4]).toMatchObject({ entries: 0, missing: 1, excluded: 1 });
  expect(d.delays[0]).toMatchObject({ due: 1, observed: 0, drift: null });
});
it('keeps data retries out of immediate fills and frees cash for the next signal', () => {
  const sim = trialReplay(0, 100000, 6);
  sim.push({
    ...entry('alice', 30000),
    signal: 12000,
    dataRetry: { reason: 'Taxa não confirmada', firstAt: 15000, retries: 1 },
    settled: 60000,
    pnl: -5.1,
  });
  sim.push({ ...entry('bob', 40000, '2'), settled: 70000, pnl: 4.9 });
  const { scenarios } = sim.finish();
  const control = scenarios.find((s) => s.name === 'control')!;
  const instant = scenarios.find((s) => s.name === 'instant')!;
  expect(control).toMatchObject({ entries: 1, net: -5.1, rejectedCash: 1, excluded: 0 });
  expect(control.cash).toBeCloseTo(0.9);
  expect(instant).toMatchObject({ entries: 1, net: 4.9, rejectedCash: 0, excluded: 1 });
  expect(instant.cash).toBeCloseTo(10.9);
});
it('replays the freed balance without a tipster and counts only fully settled rounds', () => {
  const sim = trialReplay(0, 1000000, 6, 'alice');
  sim.push({ ...entry(), round: 9000, slug: 'event', settled: 45000, pnl: -5.1 });
  sim.push({ ...entry('bob', 20000, '2'), round: 9000, slug: 'event', settled: 45000, pnl: 4.9 });
  sim.push({ ...entry('bob', 400000, '3'), round: 309000, slug: 'next' });
  const d = sim.finish();
  expect(d.without).toMatchObject({ entries: 2, closed: 1, rejectedCash: 0, net: 4.9 });
  expect(d.scenarios[0]).toMatchObject({
    entries: 1,
    eventPeak: 5.1,
    peakEvent: 'event',
    rejectedCash: 2,
    net: -5.1,
  });
  expect(d.btcClosed).toBe(1);
  expect(d.btcPositive).toBe(0);
  expect(d.btcNet).toBeCloseTo(-0.2);
  expect(d.btcRounds.map((r) => r.entries)).toEqual([1, 2]);
});
it('samples only observed books in bounded windows without modifying the fill', () => {
  const p = pick();
  entryDepth(p, book, 9900);
  expect(p.lab?.capacity).toBe(2);
  shadowQuote(p, book, 14999);
  shadowQuote(p, book, 15000);
  shadowQuote(p, book, 19000);
  shadowQuote(p, { ...book, asks: [] }, 25000);
  shadowQuote(p, book, 50000);
  expect(p.lab?.quotes).toHaveLength(2);
  expect(p.lab?.quotes[0]?.cost).toBeCloseTo(0.51);
  expect(p.lab?.quotes[1]?.reason).toMatch(/Liquidez/);
  expect(p.fees).toBe(0.1);
  expect(p.odd).toBe(2);
});
it('compares target, proportional exit and zero payout without changing the main ledger', () => {
  const p = pick();
  const buy: Trade = {
    proxy_wallet: p.wallet,
    token_id: p.token,
    title: 'BTC',
    event_slug: '',
    price: 0.5,
    side: 'BUY',
    outcome: 'Up',
    timestamp: 7,
    size: 20,
    id: 'a',
  };
  const sell: Trade = { ...buy, id: 'b', timestamp: 14, side: 'SELL', size: 10 };
  observeLots(p, [buy, sell], true);
  observeLots(p, [buy, sell], true);
  expect(p.lab?.leader?.fraction).toBe(0.5);
  shadowExit(p, book, undefined, 20000, 0);
  shadowExit(p, book, undefined, 21000, 0);
  expect(p.lab?.follow?.sold).toBe(5);
  expect(p.lab?.targetNet).toBeCloseTo(4.8896);
  shadowExit(p, undefined, 0, 30000, 0);
  expect(p.lab?.followNet).toBeCloseTo(-0.1052);
  expect(p.lab?.holdNet).toBe(-5.1);
  expect(p.pnl).toBeUndefined();
  closeTrial(p, 30000, 0);
  expect(p.lab?.credits[0]).toMatchObject({ gross: 0, shares: 10, kind: 'Resolução' });
  expect(p.pnl).toBe(-5.1);
});
it('recognizes partial credits once, including the remaining official payout', () => {
  const p = pick();
  const partial = { ...book, bids: [{ price: '0.5', size: '4' }] };
  closeTrial(p, 24000, undefined, partial);
  closeTrial(p, 25000, undefined, partial);
  closeTrial(p, 26000, 1);
  expect(p.lab?.credits).toHaveLength(2);
  expect(p.lab?.credits.map((c) => c.shares)).toEqual([4, 6]);
  expect(p.pnl).toBeCloseTo(2.86);
});
it('rejects a stale BTC round even if the queue could run for another 15 minutes', () => {
  const t = 1797182000000;
  const p: PickRow = {
    wallet: 'a',
    token: '1',
    signal: t + 1000,
    price: 0.5,
    market: 'BTC',
    category: 'Bitcoin',
    slug: 'btc-updown-5m-1797182000',
    side: 'Yes',
    name: 'test',
  };
  startAudit(p, rules, t + 3000);
  const account = { cash: 1000, exposure: 0, open: 0 };
  tryEntry(p, rules, account, book, { rate: 0, exponent: 1 }, t + 300000);
  expect(account.cash).toBe(1000);
  expect(p.waitReason).toMatch(/Rodada/);
});
