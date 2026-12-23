import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  identifyCopySport,
  favoriteCopyRuleSchema,
  copySportOptions,
} from '../../packages/shared/src/index.js';
// @ts-expect-error The executor is an ESM module run directly on the VPS.
import * as copy from '../../apps/api/src/polymarket-executor-copy.mjs';
// @ts-expect-error The executor is an ESM module run directly on the VPS.
import * as runtime from '../../apps/api/src/polymarket-executor-runtime.mjs';
import {
  applyPaperEntries,
  defaults,
  type Entry,
  type State,
} from '../../apps/web/src/product/polymarket-paper-engine.js';

const { copyPositions, observeBlockedSignals } = runtime;
const { confirmSaleProceeds, recoverMissingSale } = copy;

type Trade = Parameters<typeof applyPaperEntries>[1][number];
type Book = NonNullable<ReturnType<Parameters<typeof applyPaperEntries>[3]['get']>>;
type Position = NonNullable<State['real']>['entries'][number];
const wallet = '0x' + '1'.repeat(40);
const otherWallet = '0x' + '2'.repeat(40);
const timestamp = 1_780_000_000;
const bids = [{ price: '0.5', size: '100' }];
const asks = [{ price: '0.5', size: '100' }];
const pending = { status: 'pending-reconciliation' };

afterEach(() => vi.restoreAllMocks());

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

it('records a wallet block once and still copies the signal once funding is restored', async () => {
  const options = setup();
  const real = options.state.real!;
  const trades = [trade('recoverable', '42')];
  const blocked = observeBlockedSignals(
    real,
    trades,
    options.traders,
    options.state.settings,
    'Saldo insuficiente',
    timestamp * 1000,
  );
  real.blockedSignals = blocked;
  expect(
    observeBlockedSignals(
      real,
      trades,
      options.traders,
      options.state.settings,
      'Saldo insuficiente',
      timestamp * 1000 + 5000,
    ),
  ).toBe(blocked);
  expect(blocked).toEqual([
    expect.objectContaining({
      id: 'recoverable',
      executionAttempts: 0,
      ruleAtDecision: expect.objectContaining({ stake: options.state.settings.stake }),
    }),
  ]);
  expect(real.rejected).toBeUndefined();
  const execute = vi.fn().mockResolvedValue({
    status: 'confirmed',
    orderId: 'after-funding',
    shares: 10,
    collateral: 5,
  });
  const result = await copyPositions({
    ...options,
    trades,
    executor: { execute, recover: () => [] },
  });
  expect(execute).toHaveBeenCalledTimes(1);
  expect(result.real.entries).toEqual([
    expect.objectContaining({ id: 'recoverable', orderId: 'after-funding' }),
  ]);
});

describe('esportes permitidos por favorito', () => {
  it('aceita esportes conhecidos e bloqueia dados ausentes ou conflitantes', () => {
    expect(identifyCopySport('nba-bos-atl', 'Winner', [])).toBe('basketball');
    expect(identifyCopySport('epl-che-ars', 'Total', [])).toBe('football');
    expect(
      identifyCopySport('nfl-buf-bal', 'Winner', [{ slug: 'football', label: 'Football' }]),
    ).toBe('american-football');
    expect(identifyCopySport('unknown', 'Counter-Strike: A vs B', [])).toBe('cs2');
    expect(identifyCopySport('unknown', 'Home', [{ slug: 'tennis', label: 'Tennis' }])).toBe(
      'tennis',
    );
    expect(
      identifyCopySport('nba-test', 'Home', [{ slug: 'soccer', label: 'Soccer' }]),
    ).toBeUndefined();
    expect(identifyCopySport('btc-updown-5m', 'Bitcoin', [])).toBeUndefined();
    expect(identifyCopySport('unknown', 'Team A vs B', [])).toBeUndefined();
    expect(copySportOptions).toHaveLength(18);
    for (const sports of [[], ['bad'], ['cs2', 'cs2']])
      expect(favoriteCopyRuleSchema.safeParse({ paused: false, sports }).success).toBe(false);
  });
  it('separa carteiras e não usa uma vaga com sinal bloqueado', async () => {
    const options = setup();
    const traders = new Map(options.traders);
    traders.set(wallet, { ...traders.get(wallet)!, ...{ copySports: ['football', 'cs2'] } });
    const execute = vi
      .fn()
      .mockResolvedValue({ status: 'confirmed', orderId: 'ok', shares: 10, collateral: 5 });
    const result: State = await copyPositions({
      ...options,
      traders,
      executor: { wallet, execute },
      trades: [
        { ...trade('wrong', '42'), copySport: 'basketball' },
        trade('missing', '43'),
        { ...trade('allowed', '44'), copySport: 'cs2' },
        trade('other', '42', otherWallet),
      ],
    });
    expect(execute).toHaveBeenCalledTimes(2);
    expect(result.real?.entries.map((e) => e.id)).toEqual(['allowed', 'other']);
    expect(result.real?.rejected?.map((e) => e.reason)).toEqual([
      expect.stringContaining('fora da seleção'),
      expect.stringContaining('não identificado'),
    ]);
    expect(result.real?.liquidityQueue ?? []).toEqual([]);
  });
});

describe('real liquidity queue', () => {
  async function queueSignal(sport?: Trade['copySport']) {
    const options = setup();
    const signal = {
      ...trade('waiting', '42'),
      observedAt: timestamp * 1000 + 500,
      signalSource: 'Pomet Chasing' as const,
    };
    if (sport) signal.copySport = sport;
    const now = vi.spyOn(Date, 'now').mockReturnValue(timestamp * 1000 + 2000);
    const execute = vi.fn().mockResolvedValue({
      status: 'confirmed',
      orderId: 'after-liquidity',
      shares: 10,
      collateral: 5,
    });
    const executor = { wallet, execute, recover: () => [] };
    const thin = new Map(options.books);
    thin.set('42', { ...thin.get('42')!, asks: [{ price: '0.5', size: '1' }] });
    const state: State = await copyPositions({
      ...options,
      executor,
      books: thin,
      trades: [signal],
    });
    expect(execute).not.toHaveBeenCalled();
    expect(state.real?.rejected).toEqual([]);
    expect(state.real?.liquidityQueue).toEqual([
      {
        account: wallet,
        trade: signal,
        queuedAt: timestamp * 1000 + 2000,
        expiresAt: timestamp * 1000 + 900_000,
      },
    ]);
    return { options, signal, now, execute, executor, thin, state };
  }

  it.each([
    ['football', true],
    ['basketball', false],
    [undefined, false],
  ] as const)('revalida o esporte %s ao voltar a liquidez', async (sport, permitted) => {
    const { options, signal, execute, executor, state } = await queueSignal(sport);
    const traders = new Map([[wallet, { userName: 'Tipster', copySports: ['football'] }]]);
    const result: State = await copyPositions({
      ...options,
      traders,
      executor,
      state,
      trades: [signal],
    });
    expect(result.real?.liquidityQueue).toEqual([]);
    expect(execute).toHaveBeenCalledTimes(permitted ? 1 : 0);
    if (!permitted) expect(result.real?.rejected?.[0]?.reason).toContain('Esporte');
  });

  it('evita enviar a ordem se o filtro muda depois da cotação ou não pode ser relido', async () => {
    const { options, signal, execute, executor, state } = await queueSignal('hockey');
    const args = { ...options, executor, state, trades: [signal] };
    const unavailable: State = await copyPositions({
      ...args,
      refreshFavorite: async () => {
        throw new Error('offline');
      },
    });
    expect(unavailable.real?.liquidityQueue).toEqual(state.real?.liquidityQueue);
    expect(unavailable.real?.rejected).toEqual([]);
    const result: State = await copyPositions({
      ...args,
      refreshFavorite: async () => ({ copySports: ['football'] }),
    });
    expect(result.real?.liquidityQueue).toEqual([]);
    expect(result.real?.rejected?.[0]?.reason).toContain('Esporte');
    expect(execute).not.toHaveBeenCalled();
    const allowed: State = await copyPositions({
      ...args,
      refreshFavorite: async () => ({ copySports: ['hockey'] }),
    });
    expect(allowed.real?.entries[0]?.id).toBe(signal.id);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('retains a signal when data is briefly unavailable and submits once when the fresh book fills the stake', async () => {
    const { options, now, execute, executor, state } = await queueSignal();
    now.mockReturnValue(timestamp * 1000 + 60_000);
    const retained: State = await copyPositions({
      ...options,
      executor,
      state,
      trades: [],
    });
    expect(retained.real?.liquidityQueue).toEqual(state.real?.liquidityQueue);
    const [waiting] = retained.real!.liquidityQueue!;
    const filled: State = await copyPositions({
      ...options,
      executor,
      state: retained,
      trades: [waiting!.trade],
    });
    await copyPositions({ ...options, executor, state: filled, trades: [waiting!.trade] });
    expect(execute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'buy:waiting' }));
    expect(filled.real?.entries[0]).toMatchObject({
      orderId: 'after-liquidity',
      signalSource: 'Pomet Chasing',
      observedAt: timestamp * 1000 + 500,
      decisionAt: timestamp * 1000 + 60000,
    });
    expect(filled.real?.liquidityQueue).toEqual([]);
  });

  it('retains the original deadline if a read fails before signing', async () => {
    const { options, state, signal, executor, execute } = await queueSignal();
    execute.mockResolvedValueOnce({ status: 'preflight-unavailable' });
    const after = await copyPositions({ ...options, state, executor, trades: [signal] });
    expect(after.real.liquidityQueue).toEqual(state.real?.liquidityQueue);
    expect(after.real.entries).toEqual([]);
    expect(after.real.rejected).toEqual([]);
    expect(after.real.issue).toContain('Nenhuma compra enviada');
  });
  it('expires at fifteen minutes from the signal without renewing the deadline', async () => {
    const { options, signal, now, execute, executor, thin, state } = await queueSignal();
    now.mockReturnValue(timestamp * 1000 + 895_000);
    const retained: State = await copyPositions({
      ...options,
      executor,
      books: thin,
      state,
      trades: [signal],
    });
    expect(retained.real?.liquidityQueue).toEqual(state.real?.liquidityQueue);
    now.mockReturnValue(timestamp * 1000 + 900_000);
    const expired: State = await copyPositions({
      ...options,
      executor,
      state: retained,
      trades: [signal],
    });
    expect(execute).not.toHaveBeenCalled();
    expect(expired.real?.liquidityQueue).toEqual([]);
    expect(expired.real?.rejected?.[0]).toMatchObject({
      id: 'waiting',
      reason: 'Prazo para aguardar liquidez encerrado.',
      executionAttempts: 0,
    });
  });

  it('cancels a queued purchase when the tipster sells before liquidity returns', async () => {
    const { options, signal, execute, executor, state } = await queueSignal();
    const result: State = await copyPositions({
      ...options,
      executor,
      state,
      trades: [signal],
      feedTrades: [{ ...signal, id: 'sold', side: 'SELL', timestamp: signal.timestamp + 1 }],
    });
    expect(execute).not.toHaveBeenCalled();
    expect(result.real?.liquidityQueue).toEqual([]);
    expect(result.real?.rejected?.[0]?.reason).toContain('deixou de ser válido');
  });

  it('drops waiting signals from the previous trading wallet', async () => {
    const { options, execute, executor, state, signal } = await queueSignal();
    const changed: State = await copyPositions({
      ...options,
      executor: { ...executor, wallet: otherWallet },
      state,
      trades: [signal],
    });
    expect(changed.real?.liquidityQueue).toEqual([]);
    expect(execute).not.toHaveBeenCalled();
  });

  it('clears the queue on a pause and leaves an uncertain order to the order journal', async () => {
    const { options, signal, execute, executor, state } = await queueSignal();
    const paused: State = await copyPositions({
      ...options,
      executor,
      state: { ...state, real: { ...state.real!, requestedAt: null } },
      trades: [signal],
    });
    expect(paused.real?.liquidityQueue).toEqual([]);
    expect(execute).not.toHaveBeenCalled();
    execute.mockResolvedValueOnce(pending);
    const awaiting: State = await copyPositions({
      ...options,
      executor,
      state,
      trades: [signal],
    });
    const intent = execute.mock.calls[0]![0];
    await copyPositions({
      ...options,
      executor: { execute, recover: () => [{ intent, result: pending }] },
      state: awaiting,
      trades: [signal],
    });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(awaiting.real?.liquidityQueue).toEqual([]);
    expect(awaiting.real?.issue).toContain('seleções afetadas');
  });
});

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
    expect.objectContaining({
      ...first,
      saleChecks: [expect.objectContaining({ status: 'pending', intentId: 'sell:one' })],
    }),
    expect.objectContaining({ id: 'two', closeOrderId: 'exit' }),
    expect.objectContaining({ id: 'different', orderId: 'new' }),
  ]);
});

it('sells at 99.9 cents against sufficient bids even while the tipster still holds and buys are disabled', async () => {
  const position = { ...entry('one', '42'), shares: 10, orderId: 'buy' };
  const options = setup([position], { autoSell999: 1 });
  options.books.get('42')!.bids = [
    { price: '0.999', size: '4' },
    { price: '0.9995', size: '6' },
  ];
  const execute = vi
    .fn()
    .mockResolvedValue({ status: 'confirmed', shares: 10, collateral: 9.988, orderId: 'sale' });
  const result = await copyPositions({
    ...options,
    trades: [],
    allowBuy: false,
    executor: { execute },
  });
  expect(execute).toHaveBeenCalledWith(
    expect.objectContaining({
      price: 0.999,
      side: 'sell',
      amount: 10,
      closeReason: 'auto-sell-999',
    }),
  );
  expect(result.real.entries[0]).toMatchObject({
    pnl: 9.988 - 5,
    received: 9.988,
    closeOrderId: 'sale',
    closeReason: 'auto-sell-999',
  });
});

it.each([
  'ask',
  'partial depth',
  'disabled',
  'paused',
  'resolved',
  'pending sale',
  'pending redemption',
  'shared depth',
])('keeps a 99.9-cent position open when the condition is %s', async (scenario) => {
  const first = { ...entry('one', '42'), shares: 10, orderId: 'one' };
  const options = setup(
    scenario === 'shared depth' ? [first, { ...first, id: 'two', orderId: 'two' }] : [first],
    { autoSell999: scenario === 'disabled' ? 0 : 1 },
  );
  options.books.get('42')!.bids = [
    {
      price: scenario === 'ask' ? '0.998' : '0.999',
      size: scenario === 'partial depth' ? '9.99' : '10',
    },
  ];
  options.books.get('42')!.asks = [{ price: '0.999', size: '100' }];
  if (scenario === 'paused') options.state.real!.requestedAt = null;
  const execute = vi.fn();
  const redeem = vi.fn();
  await copyPositions({
    ...options,
    trades: [],
    resolutions: scenario === 'resolved' ? new Map([['42', { payout: 1 }]]) : new Map(),
    executor: {
      execute,
      redeem,
      hasRedemptionAttempt: async () => scenario === 'pending redemption',
      recover: async function* () {
        if (scenario === 'pending sale')
          yield { intent: { side: 'sell', assetId: '42', entry: { id: 'one' } }, result: pending };
      },
    },
  });
  expect(execute).not.toHaveBeenCalled();
  if (scenario === 'pending sale')
    expect(redeem).toHaveBeenCalledWith(
      [expect.objectContaining({ token: '42' })],
      new Set(['42']),
    );
});

it('retries a definitively rejected target sale with a fresh journal key', async () => {
  const options = setup([{ ...entry('one', '42'), shares: 10, orderId: 'first' }], {
    autoSell999: 1,
  });
  options.books.get('42')!.bids = [{ price: '0.999', size: '12' }];
  const execute = vi.fn().mockResolvedValue(pending);
  await copyPositions({
    ...options,
    trades: [],
    executor: {
      execute,
      recover: async function* () {
        yield {
          intent: {
            closeReason: 'auto-sell-999',
            side: 'sell',
            assetId: '42',
            entry: { id: 'one' },
            attempt: 1,
            attemptedAt: Date.now() - 65_000,
          },
          result: { status: 'rejected' },
        };
      },
    },
  });
  expect(execute).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'sell-999:one:0:2', price: 0.999 }),
  );
});

it('records a settled target sale using only matching wallet credits and waits for incomplete data', async () => {
  const intent = { assetId: '42', attemptedAt: Date.now() };
  const fill = {
    status: 'confirmed',
    orderId: 'order',
    collateral: 9.99,
    shares: 10,
    settlement: ['0xaa'],
  };
  const sale = {
    type: 'TRADE',
    side: 'SELL',
    assetId: '42',
    shares: '10',
    amount: '9.988',
    transactionHash: '0xaa',
  };
  const client = { account: { wallet } };
  const read = (items: (typeof sale)[]) =>
    async function* () {
      yield { items };
    };
  expect(
    await confirmSaleProceeds(
      client,
      intent,
      fill,
      read([sale, { ...sale, transactionHash: '0xbb' }]),
    ),
  ).toMatchObject({ status: 'confirmed', collateral: 9.988 });
  expect(
    await confirmSaleProceeds(client, intent, fill, read([{ ...sale, shares: '5' }])),
  ).toMatchObject({ status: 'pending-reconciliation' });
});

it('records the verified proceeds immediately while a fractional remainder awaits settlement', async () => {
  const options = setup([{ ...entry('fraction', '42'), shares: 10.0042, orderId: 'buy' }], {
    autoSell999: 1,
  });
  options.books.get('42')!.bids = [{ price: '0.999', size: '12' }];
  const execute = vi.fn().mockResolvedValue({
    status: 'confirmed',
    shares: 10,
    collateral: 9.989,
    orderId: 'filled',
    executedAt: 12345,
  });
  const result = await copyPositions({ ...options, trades: [], executor: { execute } });
  const row = result.real.entries[0];
  expect(row.targetSale).toEqual({ at: 12345, orderId: 'filled', received: 9.989, shares: 10 });
  expect(row.pnl).toBeUndefined();
  await copyPositions({ ...options, state: result, trades: [], executor: { execute } });
  expect(execute).toHaveBeenCalledTimes(1);
});

describe('recovery of a missing target sale', () => {
  const intent = { assetId: '42', amount: 7.34, attemptedAt: 1000000 };
  const order = 'order-yandex';
  const client = { account: { wallet } };
  const pages = (items: object[]) =>
    async function* () {
      yield { items };
    };
  const services = () => ({
    listOpenOrders: pages([]),
    listAccountTrades: pages([]),
    listActivity: pages([]),
    fetchBalanceAllowance: vi.fn().mockResolvedValue({ balance: 7340000n }),
    cancelOrder: vi.fn().mockResolvedValue({ canceled: [order] }),
  });
  it('requires a durable cancellation acknowledgment and a subsequent wallet check before retrying a missing FOK', async () => {
    const api = services();
    const save = vi.fn();
    expect(await recoverMissingSale(client, intent, order, 7.34, api, false, save)).toMatchObject({
      status: 'pending-reconciliation',
    });
    expect(save).toHaveBeenCalledOnce();
    expect(await recoverMissingSale(client, intent, order, 7.34, api, true)).toMatchObject({
      status: 'rejected',
    });
    expect(api.cancelOrder).toHaveBeenCalledOnce();
    api.cancelOrder.mockResolvedValue({
      canceled: [],
      notCanceled: { [order]: 'order already matched' },
    });
    expect(await recoverMissingSale(client, intent, order, 7.34, api)).toMatchObject({
      status: 'pending-reconciliation',
    });
  });
  it('accounts only for a partial fill with matching wallet proceeds after cancellation', async () => {
    const api = services();
    api.listAccountTrades = pages([
      {
        id: 'trade',
        takerOrderId: order,
        assetId: '42',
        side: 'SELL',
        status: 'CONFIRMED',
        transactionHash: '0xaa',
        size: '2',
        matchedAt: new Date(intent.attemptedAt).toISOString(),
      },
    ]);
    api.listActivity = pages([
      {
        type: 'TRADE',
        assetId: '42',
        side: 'SELL',
        transactionHash: '0xaa',
        shares: 2,
        amount: 1.996,
      },
    ]);
    api.fetchBalanceAllowance.mockResolvedValue({ balance: 5340000n });
    expect(await recoverMissingSale(client, intent, order, 7.34, api, true)).toMatchObject({
      status: 'confirmed',
      shares: 2,
      collateral: 1.996,
    });
    api.listActivity = pages([]);
    expect(await recoverMissingSale(client, intent, order, 7.34, api, true)).toMatchObject({
      status: 'pending-reconciliation',
    });
  });

  it('retires a missing FOK after a separately confirmed wallet cashout, without crediting that sale twice', async () => {
    const walletClient = { account: { wallet, walletType: 3 } };
    const api = { ...services(), listWalletOpenOrders: vi.fn(pages([])) };
    const external = {
      assetId: intent.assetId,
      transactionHash: '0x' + 'a'.repeat(64),
      side: 'SELL',
      type: 'TRADE',
      shares: 7.34,
      amount: 7.3323,
    };
    api.listActivity = pages([external]);
    api.fetchBalanceAllowance.mockResolvedValue({ balance: 0n });
    const check = (retired: boolean, save = vi.fn()) =>
      recoverMissingSale(walletClient, intent, order, 7.343284, api, retired, save);
    expect((await check(true)).status).toBe('pending-reconciliation');
    api.listAccountTrades = pages([{ ...external, status: 'CONFIRMED', takerOrderId: 'manual' }]);
    const save = vi.fn();
    expect((await check(false, save)).status).toBe('pending-reconciliation');
    expect(save).toHaveBeenCalledOnce();
    expect(await check(true)).toMatchObject({ status: 'rejected', orderId: order });
    expect(api.listWalletOpenOrders).toHaveBeenCalledWith(walletClient, {}, expect.anything());
    api.listActivity = pages([{ ...external, shares: 6 }]);
    expect((await check(true)).status).toBe('pending-reconciliation');
  });
});
