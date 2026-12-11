import { expect, it, vi } from 'vitest';
// @ts-expect-error The executor is an ESM module run directly on the VPS.
import * as costs from '../../apps/api/src/polymarket-executor-costs.mjs';
// @ts-expect-error The executor is an ESM module run directly on the VPS.
import { copyPositions } from '../../apps/api/src/polymarket-executor-runtime.mjs';
import {
  polymarketPaperStateSchema,
  positionBalance,
  positionCost,
  positionEntryTime,
  type RealPosition,
} from '../../packages/shared/src/polymarket-trades.js';
import {
  openPolymarketExposure,
  settledPolymarket,
} from '../../apps/web/src/product/overview-bankroll.js';
import { calendarPolymarketResults } from '../../apps/web/src/product/calendar-model.js';
import { paperTelegramMessages } from '../../apps/worker/src/polymarket-paper-telegram.js';
import {
  positionRealized,
  positionRealizations,
  tradingFees,
  portfolioResult,
} from '../../packages/shared/src/polymarket-results.js';

const { reconcileEntryCosts, reconcileSaleCosts } = costs;
const wallet = '0x' + '1'.repeat(40);
const client = { account: { wallet } };
const hash = (char: string) => '0x' + char.repeat(64);
const timestamp = Date.parse('2026-12-10T03:00:02Z');
function entry(fields: Partial<RealPosition> = {}): RealPosition {
  return {
    id: 'one',
    orderId: 'one',
    wallet,
    trader: 'A',
    market: 'G2 vs NIP',
    side: 'NIP',
    token: '42',
    at: timestamp - 15_000,
    confirmedAt: timestamp,
    shares: 8.049179,
    stake: 4.90999919,
    odd: 1.64,
    ...fields,
  };
}
function buy(char: string, amount = 5.005739, shares = 8.049179) {
  return {
    wallet,
    timestamp,
    type: 'TRADE',
    side: 'BUY',
    amount,
    shares,
    transactionHash: hash(char),
    assetId: '42',
  };
}
function read(...rows: (ReturnType<typeof buy> & { price?: number })[]) {
  return async function* () {
    for (const row of rows) yield { items: [row] };
  };
}

it('uses all confirmed hashes once, including across pages, without guessing a missing fill', async () => {
  const order = entry({ entryTransactions: [hash('a'), hash('b')] });
  const first = buy('a', 2, 3);
  const second = buy('b', 3.005739, 5.049179);
  await reconcileEntryCosts(client, [order], read(first, buy('c')));
  expect(order.entryFees).toBeUndefined();
  await reconcileEntryCosts(client, [order], read(first, first, second, buy('c')));
  expect(positionCost(order)).toBeCloseTo(5.005739, 8);
  const again = vi.fn();
  await reconcileEntryCosts(client, [order], again);
  expect(again).not.toHaveBeenCalled();
  const saved = polymarketPaperStateSchema.parse({
    revision: 1,
    state: {
      settings: {},
      startedAt: null,
      entries: [],
      real: { requestedAt: null, entries: [order] },
    },
  });
  expect(saved.state?.real?.entries[0]?.entryTransactions).toEqual(order.entryTransactions);
});

it('updates legacy realized PnL once without changing the settlement time or sending another order', async () => {
  const order = entry({ settledAt: timestamp + 1000, received: 4.024589, pnl: -0.88541019 });
  const execute = vi.fn();
  const { real } = await copyPositions({
    executor: {
      execute,
      reconcileEntryCosts: (rows: RealPosition[]) =>
        reconcileEntryCosts(client, rows, read(buy('a'))),
    },
    state: {
      settings: {},
      startedAt: null,
      entries: [],
      real: { requestedAt: null, entries: [order] },
    },
    trades: [],
    profiles: new Map(),
    allowBuy: false,
  });
  const result = real.entries[0];
  expect(result.pnl).toBeCloseTo(-0.98115, 8);
  expect(result.settledAt).toBe(order.settledAt);
  expect(result.settlementLoggedAt).toBeUndefined();
  expect(order.entryFees).toBeUndefined();
  expect(execute).not.toHaveBeenCalled();
});

it('leaves conflicting, reused, stale or unrelated wallet evidence pending', async () => {
  const order = entry();
  const other = entry({ id: 'two', orderId: 'two' });
  await reconcileEntryCosts(
    client,
    [order],
    read(
      { ...buy('a'), wallet: '0x' + '3'.repeat(40) },
      { ...buy('b'), side: 'SELL' },
      { ...buy('c'), timestamp: timestamp + 120_000 },
      { ...buy('d'), assetId: '43' },
      buy('e', 3),
      buy('e', 5),
    ),
  );
  expect(order.entryFees).toBeUndefined();
  await reconcileEntryCosts(client, [order, other], read(buy('a')));
  await reconcileEntryCosts(client, [order, other], read(buy('a'), buy('b', 5.08)));
  expect([order.entryFees, other.entryFees]).toEqual([undefined, undefined]);
  await reconcileEntryCosts(client, [order, other], read(buy('a'), buy('b')));
  expect([positionCost(order), positionCost(other)]).toEqual([5.005739, 5.005739]);
});

it('counts each bet once, separates sale residues and uses the same cost and São Paulo date in reports', () => {
  const partial = entry({
    shares: 10,
    stake: 4.9,
    entryFees: 0.1,
    exit: { filled: 4, proceeds: 3, fingerprint: 'sell' },
  });
  const residual = entry({
    shares: 10,
    stake: 4.9,
    entryFees: 0.1,
    exit: { filled: 9.995, proceeds: 9, fingerprint: 'exit' },
  });
  const paid = entry({
    eventDate: '2026-12-09',
    received: 4.024589,
    entryFees: 0.09573981,
    pnl: -0.98115,
    settledAt: timestamp + 1000,
    redemptionTx: hash('d'),
  });
  expect(positionEntryTime(paid)).toBe(timestamp);
  expect(positionBalance(residual).residual).toBe(true);
  expect(positionBalance(partial)).toMatchObject({ residual: false, cost: 3 });
  expect(positionBalance(paid)).toEqual({ residual: false, remaining: 0, cost: 0 });
  const exposure = openPolymarketExposure([partial, residual, paid]);
  expect(exposure).toMatchObject({ count: 2, residual: 1 });
  expect(exposure.cost).toBeCloseTo(3.0025, 8);
  const day = settledPolymarket([partial, residual, paid], '2026-12-09');
  expect(day).toEqual({ count: 1, profit: -0.98115 });
  expect(calendarPolymarketResults([partial, residual, paid], '2026-12').total).toBe(day.profit);
  const messages = paperTelegramMessages(
    {
      settings: {},
      startedAt: null,
      entries: [],
      real: { requestedAt: timestamp, entries: [paid] },
    },
    timestamp + 3600_000,
  );
  expect(messages.find((row) => row.kind === 'hourly')?.text).toContain(
    'Apostas feitas 1 · Encerradas 1',
  );
  expect(messages.find((row) => row.kind === 'close')?.text).toContain('4,02');
});

function sold(id = 's', saleAt = timestamp) {
  return entry({
    id,
    orderId: id,
    stake: 4.9,
    shares: 10,
    entryFees: 0.1,
    exit: { filled: 9.995, proceeds: 8.99, fingerprint: id },
    sales: [{ at: saleAt, shares: 9.995, received: 8.99, target: true, orderId: id }],
    targetSale: { at: saleAt, shares: 9.995, received: 8.99, orderId: id },
  });
}
function credit(char: string) {
  return { ...buy(char, 8.99, 9.995), side: 'SELL', price: 0.9 };
}

it('separates an execution price adjustment from the fee and preserves the full debit on replay', async () => {
  const row = entry({
    shares: 13.83333,
    stake: 4.8416669,
    entryFees: 0.1759531,
    received: 0,
    pnl: -5.01762,
    settledAt: timestamp + 500,
  });
  expect(costs.hasPendingFees(row)).toBe(true);
  const evidence = { ...buy('a', 5.01762, row.shares), price: 4.86 / row.shares };
  await reconcileEntryCosts(client, [row], read({ ...evidence, amount: 5.02 }));
  expect(row.stake).toBe(4.8416669);
  await reconcileEntryCosts(client, [row], read(evidence));
  expect(row.stake).toBe(4.86);
  expect(row.odd).toBeCloseTo(row.shares / 4.86, 8);
  expect(row.entryFees).toBe(0.15762);
  expect(positionCost(row)).toBeCloseTo(5.01762, 8);
  expect(row.pnl).toBeCloseTo(-5.01762, 8);
  expect(costs.hasPendingFees(row)).toBeFalsy();
});

it('uses each matched transaction price and rejects inconsistent price evidence', async () => {
  const row = entry({ shares: 10, stake: 4.88, entryTransactions: [hash('a'), hash('b')] });
  const a = { ...buy('a', 2.05, 4), price: 0.5 };
  const b = { ...buy('b', 2.94, 6), price: 0.48 };
  await reconcileEntryCosts(client, [row], read(a, { ...a, price: 0.48 }, b));
  expect(row.entryFees).toBeUndefined();
  await reconcileEntryCosts(client, [row], read(a, b));
  expect(row.entryFees).toBe(0.11);
  expect(positionCost(row)).toBeCloseTo(4.99, 8);
});

it('normalizes a legacy automatic sale once and reconciles its fee even with a known entry cost', async () => {
  const row = sold();
  delete row.sales;
  expect(costs.hasPendingFees(row)).toBe(true);
  await reconcileSaleCosts(client, [row], read(credit('a')));
  await reconcileSaleCosts(client, [row], read(credit('a')));
  expect(row.sales).toHaveLength(1);
  expect(row.sales?.[0]).toMatchObject({ target: true, orderId: 's', received: 8.99 });
  expect(tradingFees([row]).sales).toBeCloseTo(0.0055, 8);
  expect(tradingFees([row]).pending).toBe(0);
  expect(costs.hasPendingFees(row)).toBeFalsy();
});

it('matches identical sale groups only with complete evidence and does not charge a net fill twice', async () => {
  const rows = [sold('one'), sold('two')];
  await reconcileSaleCosts(client, rows, read(credit('a'), credit('a')));
  expect(tradingFees(rows).pending).toBe(2);
  await reconcileSaleCosts(client, rows, read(credit('a'), { ...credit('b'), price: 0.91 }));
  expect(tradingFees(rows).pending).toBe(2);
  await reconcileSaleCosts(client, rows, read(credit('a'), credit('b')));
  expect(tradingFees(rows).pending).toBe(0);
  expect(tradingFees(rows).sales).toBeCloseTo(0.011, 8);
  expect(tradingFees(rows).total).toBeCloseTo(0.211, 8);
  expect(positionRealized(rows[0]!)).toBeCloseTo(3.9925, 8);
  const reread = vi.fn();
  await reconcileSaleCosts(client, rows, reread);
  expect(reread).not.toHaveBeenCalled();
});

it('replaces a gross receipt with the verified credit once and preserves the old snapshot', async () => {
  const prior = sold();
  const sale = { ...prior.sales![0]!, transactions: [hash('a')], received: 8.9955 };
  const row = {
    ...prior,
    sales: [sale],
    exit: { ...prior.exit!, proceeds: 8.9955 },
    pnl: 4,
    received: 9,
    settledAt: timestamp + 500,
  };
  const copy = { ...row };
  await reconcileSaleCosts(client, [copy], read(credit('b')));
  expect(copy.sales[0]!.fee).toBeUndefined();
  await reconcileSaleCosts(client, [copy], read(credit('a')));
  expect(copy.sales[0]!.fee).toBeCloseTo(0.0055);
  expect(copy.pnl).toBeCloseTo(3.9945);
  expect(copy.received).toBeCloseTo(8.9945);
  expect(copy.exit.proceeds).toBeCloseTo(8.99);
  expect(row.exit.proceeds).toBe(8.9955);
  expect(row.sales[0]!.fee).toBeUndefined();
});

it('attributes the partial sale and redemption to the game day while retaining both ledger timestamps', () => {
  const first = timestamp - 60000;
  const partial = {
    ...sold('one', first),
    eventDate: '2026-12-09',
    at: first - 1000,
    confirmedAt: first - 1000,
  };
  expect(positionRealizations(partial)).toHaveLength(1);
  const closed = {
    ...partial,
    settledAt: timestamp,
    pnl: 3.995,
    received: 8.995,
    redemptionTx: hash('b'),
  };
  const ledger = positionRealizations(closed);
  expect(ledger.map((movement) => movement.at)).toEqual([first, timestamp]);
  expect(ledger[0]?.pnl).toBeCloseTo(3.9925, 8);
  expect(ledger[1]?.pnl).toBeCloseTo(0.0025, 8);
  expect(ledger.reduce((n, r) => n + r.cost, 0)).toBeCloseTo(5, 8);
  expect(settledPolymarket([partial], '2026-12-09')).toEqual({
    count: 0,
    profit: expect.closeTo(3.9925, 8),
  });
  expect(settledPolymarket([closed], '2026-12-09')).toEqual({ count: 1, profit: 3.995 });
  expect(settledPolymarket([closed], '2026-12-10')).toEqual({ count: 0, profit: 0 });
  expect(calendarPolymarketResults([closed], '2026-12').total).toBeCloseTo(3.995, 8);
  const messages = paperTelegramMessages(
    { settings: {}, startedAt: null, entries: [], real: { requestedAt: first, entries: [closed] } },
    timestamp,
  );
  expect(messages.find((r) => r.kind === 'daily')?.text).toMatch(/Resultado do período .*3,99/);
});

it('reports fees by trade date, excludes rejections and distinguishes unavailable fees from zero', () => {
  const s = sold('one', timestamp + 1000);
  s.sales![0]!.fee = 0.0055;
  expect(tradingFees([s, entry({ reason: 'rejeitada' })], (at) => at > timestamp)).toMatchObject({
    buys: 0,
    sales: 0.0055,
    pending: 0,
  });
  expect(tradingFees([entry()])).toMatchObject({ total: null, pending: 1 });
  expect(tradingFees([entry({ entryFees: 0 })])).toMatchObject({ total: 0, pending: 0 });
  const undated = entry({
    stake: 5,
    shares: 10,
    exit: { filled: 6, proceeds: 4, fingerprint: 'old' },
  });
  expect(positionRealizations(undated)).toEqual([{ at: undefined, cost: 3, pnl: 1 }]);
  expect(settledPolymarket([undated], '2026-12-10')).toEqual({ count: 0, profit: 0 });
  expect(settledPolymarket([{ ...undated, eventDate: '2026-12-10' }], '2026-12-10')).toEqual({
    count: 0,
    profit: 1,
  });
});

it('uses wallet value once and removes net contributions, including a zero opening balance', () => {
  const bankroll = {
    initial: 0,
    movements: [
      { id: 'i', at: 1, kind: 'deposit' as const, amount: 150 },
      { id: 'o', at: 2, kind: 'withdrawal' as const, amount: 45 },
    ],
  };
  expect(portfolioResult(bankroll, 100)).toBe(-5);
  expect(portfolioResult(bankroll, null)).toBeNull();
  expect(
    portfolioResult({ ...bankroll, sync: { wallet, from: 0, issue: 'wallet-changed' } }, 120),
  ).toBeNull();
  expect(portfolioResult({ movements: [] }, 100)).toBeNull();
});
