import { expect, it, vi } from 'vitest';
// @ts-expect-error The executor is an ESM module run directly on the VPS.
import { copyPositions } from '../../apps/api/src/polymarket-executor-runtime.mjs';
import {
  applyPaperEntries,
  defaults,
  type Entry,
  type State,
} from '../../apps/web/src/product/polymarket-paper-engine.js';

type Trade = Parameters<typeof applyPaperEntries>[1][number];
type Book = NonNullable<ReturnType<Parameters<typeof applyPaperEntries>[3]['get']>>;
type Position = NonNullable<State['real']>['entries'][number];
const wallet = '0x' + '1'.repeat(40);
const otherWallet = '0x' + '2'.repeat(40);
const timestamp = 1_780_000_000;
const bids = [{ price: '0.5', size: '100' }];
const asks = [{ price: '0.5', size: '100' }];
const pending = { status: 'pending-reconciliation' };

function entry(id: string, token: string): Entry {
  return {
    id,
    token,
    wallet,
    market: 'Time A x Time B',
    side: 'Time A',
    trader: 'Tipster',
    at: timestamp * 1000,
    stake: 5,
    odd: 2,
  };
}

function trade(id: string, tokenId: string, tipster = wallet): Trade {
  return {
    id,
    tokenId,
    wallet: tipster,
    timestamp,
    market: 'Time A x Time B',
    eventSlug: 'match',
    outcome: 'Time A',
    side: 'BUY',
    price: 0.5,
    quantity: 10,
    tags: [],
    exposure: null,
  };
}

function setup(entries: Position[] = [], settings: Partial<State['settings']> = {}) {
  const state: State = {
    settings: { ...defaults, ...settings },
    startedAt: null,
    entries: [],
    real: { requestedAt: timestamp * 1000 - 1000, entries },
  };
  const books = new Map<string, Book>(
    ['42', '43', '44'].map((asset_id) => [asset_id, { asset_id, asks, bids, min_order_size: '1' }]),
  );
  return {
    state,
    books,
    traders: new Map([
      [wallet, { userName: 'Tipster' }],
      [otherWallet, { userName: 'Outro tipster' }],
    ]),
    profiles: new Map(),
    selectEntries: applyPaperEntries,
  };
}

const recoveredOrder = {
  intent: { side: 'buy', assetId: '42', amount: 5, entry: entry('older', '42') },
  result: pending,
};

it('keeps an unknown purchase in reconciliation and executes a different selection', async () => {
  const execute = vi.fn(async () => ({
    status: 'confirmed',
    orderId: 'confirmed',
    shares: 10,
    collateral: 5,
  }));
  const options = setup();
  const result = await copyPositions({
    ...options,
    executor: {
      execute,
      recover: async function* () {
        yield recoveredOrder;
        yield {
          intent: { side: 'buy', assetId: '44', entry: entry('recovered', '44') },
          result: { status: 'confirmed', orderId: 'found', shares: 10, collateral: 5 },
        };
      },
    },
    trades: [trade('same', '42', otherWallet), trade('different', '43')],
  });

  expect(execute.mock.calls).toEqual([[expect.objectContaining({ id: 'buy:different' })]]);
  expect(result.real.entries).toEqual([
    expect.objectContaining({ id: 'recovered', orderId: 'found' }),
    expect.objectContaining({ id: 'different' }),
  ]);
  expect(result.real.issue).toContain('seleções afetadas');
});

it('reserves the pending purchase against position and exposure limits', async () => {
  const execute = vi.fn();
  for (const settings of [{ maxOpen: 1 }, { maxExposure: 9 }]) {
    const result = await copyPositions({
      ...setup([], settings),
      executor: {
        execute,
        recover: async function* () {
          yield recoveredOrder;
        },
      },
      trades: [trade('different', '43')],
    });
    expect(result.real.entries).toEqual([]);
    expect(result.real.rejected).toEqual([
      expect.objectContaining({ id: 'different', reason: expect.stringContaining('Limite') }),
    ]);
  }
  expect(execute).not.toHaveBeenCalled();
});

it('processes an independent buy after a new purchase becomes pending', async () => {
  const execute = vi
    .fn()
    .mockResolvedValueOnce(pending)
    .mockResolvedValueOnce({ status: 'confirmed', orderId: 'second', shares: 10, collateral: 5 });
  const result = await copyPositions({
    ...setup(),
    executor: { execute },
    trades: [trade('first', '42'), trade('same', '42', otherWallet), trade('different', '43')],
  });

  expect(execute.mock.calls).toEqual([
    [expect.objectContaining({ id: 'buy:first' })],
    [expect.objectContaining({ id: 'buy:different' })],
  ]);
  expect(result.real.entries).toEqual([expect.objectContaining({ id: 'different' })]);
  expect(result.real.issue).toContain('seleções afetadas');
});

it('continues after a sale is pending, while blocking trades on its selection', async () => {
  const first = { ...entry('one', '42'), shares: 10, orderId: 'first' };
  const second = { ...entry('two', '43'), shares: 10, orderId: 'second' };
  const execute = vi
    .fn()
    .mockResolvedValueOnce(pending)
    .mockResolvedValueOnce({ status: 'confirmed', orderId: 'exit', shares: 10, collateral: 5 })
    .mockResolvedValueOnce({ status: 'confirmed', orderId: 'new', shares: 10, collateral: 5 });
  const result = await copyPositions({
    ...setup([first, second]),
    executor: { execute },
    trades: [trade('same', '42'), trade('different', '44')],
    profiles: new Map([
      [
        wallet,
        {
          complete: true,
          open: [],
          closed: [first, second].map((position) => ({
            tokenId: position.token,
            activityAt: timestamp,
          })),
        },
      ],
    ]),
  });

  expect(execute.mock.calls).toEqual([
    [expect.objectContaining({ id: 'sell:one' })],
    [expect.objectContaining({ id: 'sell:two' })],
    [expect.objectContaining({ id: 'buy:different' })],
  ]);
  expect(result.real.entries).toEqual([
    first,
    expect.objectContaining({ id: 'two', closeOrderId: 'exit' }),
    expect.objectContaining({ id: 'different', orderId: 'new' }),
  ]);
});
