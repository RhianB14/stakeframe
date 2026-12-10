import { expect, it, vi } from 'vitest';
import { polymarketPaperStateSchema } from '../../packages/shared/src/polymarket-trades.js';
// @ts-expect-error The executor is an ESM module run directly on the VPS.
import { reconcileManualSales } from '../../apps/api/src/polymarket-executor-manual-sales.mjs';
// @ts-expect-error The executor is an ESM module run directly on the VPS.
import * as trading from '../../apps/api/src/polymarket-executor-runtime.mjs';
import { paperTelegramMessages } from '../../apps/worker/src/polymarket-paper-telegram.js';

const { copyPositions, confirmResolvedLosses } = trading;
const wallet = '0x' + '1'.repeat(40);
const client = { account: { wallet } };
const at = 1_785_000_000_000;
const transaction = (char: string) => '0x' + char.repeat(64);
type Snapshot = NonNullable<ReturnType<typeof polymarketPaperStateSchema.parse>['state']>;
type Entry = NonNullable<Snapshot['real']>['entries'][number];

function entry(id: string, shares: number, executedAt = at, token = '42'): Entry {
  return {
    id,
    shares,
    executedAt,
    token,
    wallet,
    at,
    orderId: id,
    stake: 5,
    odd: 2,
    trader: 'Tipster',
    market: 'Jogo',
    side: 'Time A',
  };
}

function sale(char: string, shares: number, amount: number, timestamp = at + 1000, assetId = '42') {
  return {
    type: 'TRADE',
    side: 'SELL',
    assetId,
    shares,
    amount,
    timestamp,
    transactionHash: transaction(char),
  };
}

async function* pages<T>(...items: T[][]) {
  for (const rows of items) yield { items: rows };
}

const soldOut = {
  wallet,
  assetId: '42',
  currentSize: '0',
  status: 'CLOSED',
  redeemable: false,
  lastEventAt: at + 1000,
};

it('keeps a residual when a closed position still holds shares or the position is missing', async () => {
  const rows = [entry('one', 10.006)];
  const api = {
    listActivity: () => pages([sale('e', 10, 9.99)]),
    listPositions: vi
      .fn()
      .mockReturnValueOnce(pages([]))
      .mockReturnValueOnce(pages([{ ...soldOut, currentSize: '0.006', redeemable: true }]))
      .mockReturnValueOnce(pages([{ ...soldOut, lastEventAt: at + 4000 }])),
  };
  for (let i = 0; i < 3; i++) {
    await reconcileManualSales(client, rows, new Set(), [], api);
    expect(rows[0]?.pnl).toBeUndefined();
    expect(rows[0]?.exit?.proceeds).toBe(9.99);
  }
});

it('splits confirmed proceeds by FIFO across entries and closes the rounded remainder only with wallet evidence', async () => {
  const entries = [entry('second', 10.612412, at + 10), entry('first', 11.02)];
  const withdrawal = sale('a', 21.63, 21.60729);
  const api = {
    listActivity: vi.fn(() => pages([sale('b', 1, 0.5, at - 1000)], [withdrawal])),
    listPositions: vi
      .fn()
      .mockReturnValueOnce(pages([{ assetId: '42', currentSize: '2' }]))
      .mockReturnValueOnce(pages([soldOut])),
  };

  await reconcileManualSales(client, entries, new Set(), [], api);
  expect(entries[0]?.pnl).toBeUndefined();
  expect(entries[0]?.exit?.filled).toBeCloseTo(10.61);
  expect(entries[1]?.settledAt).toBe(withdrawal.timestamp);
  const snapshot = polymarketPaperStateSchema.parse({
    revision: 2,
    state: {
      settings: { telegramEntry: 0 },
      startedAt: null,
      entries: [],
      real: { requestedAt: null, entries },
    },
  }).state!;
  const restoredEntries = snapshot.real!.entries;
  await reconcileManualSales(client, restoredEntries, new Set(), [], api);
  expect(restoredEntries[0]?.settledAt).toBe(withdrawal.timestamp);
  expect(restoredEntries[0]?.manualSales).toHaveLength(1);
  expect(restoredEntries.reduce((total, row) => total + (row.received ?? 0), 0)).toBeCloseTo(
    21.60729,
  );
  expect(
    paperTelegramMessages(snapshot, Date.now()).filter((message) =>
      message.text.includes('Cashout manual'),
    ),
  ).toHaveLength(2);
});

it('counts a duplicated wallet page once and deducts purchase costs on a manual exit', async () => {
  const rows = [{ ...entry('one', 10), entryFees: 0.15 }];
  const first = sale('a', 5, 3);
  const api = { listActivity: () => pages([first], [first, sale('b', 5, 4)]) };
  await reconcileManualSales(client, rows, new Set(), [], api);
  expect(rows[0]?.manualSales).toHaveLength(2);
  expect(rows[0]?.received).toBe(7);
  expect(rows[0]?.pnl).toBeCloseTo(1.85);
});

it('preserves an open remainder, ignores bot sales and only reconciles another confirmed manual transaction once', async () => {
  const entries = [entry('bet', 12), entry('pending', 4, at, '43')];
  entries[0]!.exit = { filled: 2, proceeds: 1.2, fingerprint: 'bot-order' };
  const api = {
    listActivity: vi.fn(() =>
      pages([sale('a', 2, 1.2), sale('b', 3, 2.1), sale('c', 4, 2.5, at + 1000, '43')]),
    ),
    listAccountTrades: vi.fn(() =>
      pages([
        { transactionHash: transaction('a'), takerOrderId: 'bot-order', status: 'CONFIRMED' },
        {
          transactionHash: transaction('b'),
          takerOrderId: 'external-order',
          status: 'TRADE_STATUS_CONFIRMED',
        },
      ]),
    ),
    listPositions: vi.fn(),
  };
  for (let cycle = 0; cycle < 2; cycle++) {
    await reconcileManualSales(client, entries, new Set(['43']), [], api);
  }
  expect(entries[0]?.exit?.filled).toBe(5);
  expect(entries[0]?.exit?.proceeds).toBeCloseTo(3.3);
  expect(entries[0]?.pnl).toBeUndefined();
  expect(entries[0]?.manualSales).toEqual([
    { transactionHash: transaction('b'), at: at + 1000, shares: 3, received: 2.1 },
  ]);
  expect(entries[1]?.exit).toBeUndefined();
  expect(api.listPositions).not.toHaveBeenCalled();
});

it('reconciles immediately after order recovery while paused and before redemption', async () => {
  const original = entry('bet', 12.435898);
  const execute = vi.fn();
  const executor = {
    execute,
    recover: async function* () {},
    reconcileManualSales: (entries: Entry[]) =>
      reconcileManualSales(client, entries, new Set(), [], {
        listActivity: () => pages([sale('d', 12.43, 12.41695)]),
        listPositions: () => pages([soldOut]),
      }),
    redeem: vi.fn((entries: Entry[]) => expect(entries[0]?.received).toBe(12.41695)),
  };
  const state = {
    settings: {},
    startedAt: null,
    entries: [],
    real: { requestedAt: null, entries: [original] },
  };
  const result = await copyPositions({
    executor,
    state,
    trades: [],
    profiles: new Map(),
    allowBuy: false,
  });
  expect(result.real.entries[0]).toMatchObject({
    received: 12.41695,
    pnl: 7.41695,
    settledAt: at + 1000,
  });
  expect(executor.redeem).toHaveBeenCalledOnce();
  expect(original.pnl).toBeUndefined();
  expect(execute).not.toHaveBeenCalled();
});

it('uses the wallet’s settled losing tokens across pages when the market feed is incomplete', async () => {
  const api = {
    fetchTokenReferences: vi.fn(async () => [
      { assetId: 'winner', resolved: true, finalPrice: '1' },
      { assetId: 'resolved', resolved: true, finalPrice: '0' },
      { assetId: 'live', resolved: false, finalPrice: '0' },
    ]),
    listPositions: vi.fn(async function* () {
      yield { items: [{ tokenId: 'other' }, { tokenId: 'winner' }] };
      yield { items: [{ tokenId: 'lost' }] };
    }),
  };
  expect(await confirmResolvedLosses(client, ['lost', 'winner', 'live', 'resolved'], api)).toEqual(
    new Set(['resolved', 'lost']),
  );
  expect(api.listPositions).toHaveBeenCalledWith(
    client,
    { user: wallet, status: 'REDEEMABLE_LOST', pageSize: 1000 },
    expect.anything(),
  );
});

it('closes only zero-payout positions after counting an earlier partial sale, even while paused', async () => {
  const losing = { ...entry('lost', 10), marketResolvedAt: at + 1 };
  const otherLoss = { ...entry('also-lost', 10, at, '43'), entryFees: 0.05 };
  const winner = entry('winner', 10, at, '44');
  const splitPayout = entry('split', 10, at, '45');
  const resolvedAt = at + 4000;
  const executor = {
    execute: vi.fn(),
    reconcileManualSales: (positions: Entry[], pendingSales: Set<string>) =>
      reconcileManualSales(client, positions, pendingSales, [], {
        listActivity: () => pages([sale('e', 4, 2, at + 2000)]),
      }),
  };
  const state = {
    settings: { telegramEntry: 0 },
    startedAt: null,
    entries: [],
    real: { requestedAt: null, entries: [losing, otherLoss, winner, splitPayout] },
  };
  const options = {
    executor,
    trades: [],
    profiles: new Map(),
    resolutions: new Map(
      [
        ['42', 0],
        ['43', 0],
        ['44', 1],
        ['45', 0.5],
      ].map(([token, payout]) => [
        token,
        { payout, resolvedAt: new Date(resolvedAt).toISOString() },
      ]),
    ),
    allowBuy: false,
  };
  const updated = await copyPositions({ ...options, state });
  expect(updated.real.entries).toMatchObject([
    { resolvedLoss: true, received: 2, pnl: -3, settledAt: resolvedAt, marketResolvedAt: at + 1 },
    { resolvedLoss: true, received: 0, pnl: -5.05, settledAt: resolvedAt },
    { orderId: 'winner', marketResolvedAt: expect.any(Number) },
    { orderId: 'split', marketResolvedAt: expect.any(Number) },
  ]);
  expect(updated.real.entries.slice(2).map((row: Entry) => row.pnl)).toEqual([
    undefined,
    undefined,
  ]);
  const parsed = polymarketPaperStateSchema.parse({ revision: 1, state: updated }).state!;
  expect(
    paperTelegramMessages(parsed, Date.now()).filter((message) =>
      message.text.includes('Aposta perdida'),
    ),
  ).toHaveLength(2);
  const again = await copyPositions({ ...options, state: updated });
  expect(again.real.entries).toEqual(updated.real.entries);
  expect(executor.execute).not.toHaveBeenCalled();
});

it('waits for a wallet check and keeps a pending sale isolated from other losses', async () => {
  const rows = [entry('pending', 10), entry('clear', 10, at, '43')];
  const check = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(new Set(['43']));
  const execute = vi.fn();
  const confirmResolvedLosses = vi.fn(async () => new Set(['43']));
  const executor = {
    execute,
    reconcileManualSales: check,
    confirmResolvedLosses,
    recover: async function* () {
      yield {
        intent: { side: 'sell', assetId: '42', entry: { id: 'pending' } },
        result: { status: 'pending-reconciliation' },
      };
    },
  };
  const options = {
    executor,
    trades: [],
    profiles: new Map(),
    resolutions: new Map([['42', { payout: 0 }]]),
    allowBuy: false,
  };
  const first = await copyPositions({
    ...options,
    state: {
      settings: {},
      startedAt: null,
      entries: [],
      real: { requestedAt: null, entries: rows },
    },
  });
  expect(first.real.entries.map((row: Entry) => row.pnl)).toEqual([undefined, undefined]);
  const second = await copyPositions({ ...options, state: first });
  expect(check).toHaveBeenLastCalledWith(expect.any(Array), new Set(['42']));
  expect(confirmResolvedLosses.mock.calls).toEqual([[['43']]]);
  expect(second.real.entries.map((row: Entry) => row.pnl)).toEqual([undefined, -5]);
  expect(execute).not.toHaveBeenCalled();
});
