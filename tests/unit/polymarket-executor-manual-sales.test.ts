import { expect, it, vi } from 'vitest';
import { polymarketPaperStateSchema } from '../../packages/shared/src/polymarket-trades.js';
// @ts-expect-error The executor is an ESM module run directly on the VPS.
import { reconcileManualSales } from '../../apps/api/src/polymarket-executor-manual-sales.mjs';
// @ts-expect-error The executor is an ESM module run directly on the VPS.
import { copyPositions } from '../../apps/api/src/polymarket-executor-runtime.mjs';
import { paperTelegramMessages } from '../../apps/worker/src/polymarket-paper-telegram.js';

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

it('splits confirmed proceeds by FIFO across entries and closes the rounded remainder only with wallet evidence', async () => {
  const entries = [entry('second', 10.612412, at + 10), entry('first', 11.02)];
  const withdrawal = sale('a', 21.63, 21.60729);
  const api = {
    listActivity: vi.fn(() => pages([sale('b', 1, 0.5, at - 1000)], [withdrawal])),
    listPositions: vi
      .fn()
      .mockReturnValueOnce(pages([{ assetId: '42', currentSize: '2' }]))
      .mockReturnValueOnce(pages([])),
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
  expect(entries[0]?.manualSales).toEqual([{ transactionHash: transaction('b'), at: at + 1000 }]);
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
        listPositions: () => pages([]),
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
