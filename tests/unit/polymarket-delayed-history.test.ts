import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error The executor runs ESM directly on the VPS.
import * as copy from '../../apps/api/src/polymarket-executor-copy.mjs';
// @ts-expect-error The executor runs ESM directly on the VPS.
import * as runtime from '../../apps/api/src/polymarket-executor-runtime.mjs';
// @ts-expect-error The executor runs ESM directly on the VPS.
import * as costs from '../../apps/api/src/polymarket-executor-costs.mjs';
import { pmEntries } from '../../apps/web/src/product/central-model.js';
import { polymarketPaperStateSchema } from '../../packages/shared/src/polymarket-trades.js';

const wallet = '0x' + '1'.repeat(40);
const client = { account: { wallet } };
const at = Date.now() - 3_600_000;
const intent = {
  id: 'buy:example',
  side: 'buy',
  amount: 5,
  assetId: '42',
  entry: {
    id: 'example',
    token: '42',
    wallet: '0x' + '2'.repeat(40),
    at,
    trader: 'Exemplo',
    market: 'Evento',
    side: 'A',
    stake: 5,
    odd: 2,
  },
};
const order = {
  id: 'order-1',
  side: 'BUY',
  assetId: '42',
  status: 'MATCHED',
  sizeMatched: '10',
  associateTrades: [],
};
const first = {
  id: 'a',
  assetId: '42',
  takerOrderId: order.id,
  side: 'BUY',
  traderSide: 'TAKER',
  size: '6',
  price: '0.50',
  status: 'TRADE_STATUS_CONFIRMED',
  matchedAt: new Date(at + 5000).toISOString(),
  transactionHash: '0x' + 'a'.repeat(64),
};
const second = {
  ...first,
  id: 'b',
  size: '4',
  price: '0.49',
  status: 'CONFIRMED',
  matchedAt: new Date(at + 6000).toISOString(),
  transactionHash: '0x' + 'b'.repeat(64),
};
const pending = { status: 'pending-reconciliation', orderId: order.id };
const check = (
  pages: { items: (typeof first)[]; limitReached?: boolean }[],
  overrides: Partial<typeof order> = {},
  original = intent,
) =>
  copy.reconcileDelayedFill(client, original, order.id, true, {
    fetchOrder: async () => ({ ...order, ...overrides }),
    listAccountTrades: () => pages,
  });

describe('crédito de venda confirmada sem vínculos na consulta da ordem', () => {
  const sale = {
    id: 'sell-example',
    entry: { id: intent.entry.id },
    attemptedAt: at,
    amount: 10.0042,
    side: 'sell',
    assetId: '42',
    closeReason: 'auto-sell-999',
  };
  const fill = { ...first, side: 'SELL', size: '10', price: '0.999' };
  const credit = {
    transactionHash: fill.transactionHash,
    type: 'TRADE',
    side: 'SELL',
    assetId: '42',
    wallet,
    shares: '10',
    amount: '9.989',
    price: '0.999',
  };
  const lookup = (receipts: (typeof credit)[], original = sale, trades = [fill], limited = false) =>
    copy.reconcileDelayedFill(client, original, order.id, true, {
      fetchOrder: async () => ({ ...order, side: 'SELL' }),
      listAccountTrades: () => [{ items: trades }],
      listActivity: () => [{ items: receipts, limitReached: limited }],
    });

  it('registra só o crédito líquido confirmado, preserva o resíduo e não reenvia a venda', async () => {
    const result = await lookup([credit, credit]);
    expect(result).toMatchObject({
      status: 'confirmed',
      shares: 10,
      collateral: 9.989,
      creditVerified: true,
      settlement: [fill.transactionHash],
    });
    const execute = vi.fn();
    const options = {
      executor: { wallet, execute, recover: () => [{ intent: sale, result }] },
      profiles: new Map(),
      allowBuy: false,
      trades: [],
      books: new Map([['42', { bids: [{ price: '0.999', size: '12' }] }]]),
    };
    let state = {
      settings: { autoSell999: 1 },
      startedAt: null,
      entries: [],
      real: {
        requestedAt: at,
        entries: [{ ...intent.entry, orderId: 'buy', shares: sale.amount }],
      },
    };
    for (let i = 0; i < 2; i++) state = await runtime.copyPositions({ ...options, state });
    expect(state.real.entries[0]).toMatchObject({
      exit: { filled: 10, proceeds: 9.989 },
      sales: [{ received: 9.989, orderId: order.id }],
    });
    expect(state.real.entries[0]).not.toHaveProperty('pnl');
    expect(execute).not.toHaveBeenCalled();
  });

  it('normaliza o excesso de arredondamento sem aceitar uma venda maior que o pedido', async () => {
    const split = (amount: number) =>
      copy.reconcileDelayedFill(client, { ...sale, amount }, order.id, true, {
        fetchOrder: async () => ({ ...order, side: 'SELL', sizeMatched: '3.3' }),
        listAccountTrades: () => [
          {
            items: [
              { ...fill, size: '1.1' },
              { ...fill, id: 'b', size: '2.2' },
            ],
          },
        ],
        listActivity: () => [{ items: [{ ...credit, shares: '3.3', amount: '3.296' }] }],
      });
    expect(await split(3.3)).toMatchObject({ status: 'confirmed', shares: 3.3, collateral: 3.296 });
    expect(await split(3.29999)).toEqual(pending);
  });

  it('mantém pendente a venda sem comprovante exclusivo ou com quantidade incompatível', async () => {
    for (const change of [
      { wallet: intent.entry.wallet },
      { amount: '10' },
      { amount: '0' },
      { shares: '9' },
      { assetId: '43' },
      { side: 'BUY' },
      { transactionHash: second.transactionHash },
    ])
      expect(await lookup([{ ...credit, ...change }])).toEqual(pending);
    expect(await lookup([])).toEqual(pending);
    expect(await lookup([credit], sale, [fill], true)).toEqual(pending);
    expect(
      await lookup([credit], sale, [fill, { ...fill, id: 'other', takerOrderId: 'other' }]),
    ).toEqual(pending);
    expect(await lookup([credit], { ...sale, amount: 10.01 })).toEqual(pending);
    expect(
      await lookup([{ ...credit, shares: '9.999999' }], { ...sale, amount: 10.009999 }, [
        { ...fill, size: '9.999999' },
      ]),
    ).toEqual(pending);
    expect(await lookup([credit], { ...sale, attemptedAt: Date.now() })).toEqual(pending);
    expect(await lookup([credit], { ...sale, closeReason: 'copy' })).toEqual(pending);
  });
});

describe('histórico de compras confirmadas sem vínculos na consulta da ordem', () => {
  it('mantém a consulta direta quando a ordem já traz os identificadores das execuções', async () => {
    const listAccountTrades = vi.fn((_client: unknown, { id }: { id: string }) => ({
      firstPage: async () => ({ items: [first, second].filter((row) => row.id === id) }),
    }));
    const result = await copy.reconcileDelayedFill(client, intent, order.id, true, {
      fetchOrder: async () => ({ ...order, associateTrades: [first.id, second.id, first.id] }),
      listAccountTrades,
    });
    expect(result).toMatchObject({ status: 'confirmed', orderId: order.id, shares: 10 });
    expect(listAccountTrades).toHaveBeenCalledTimes(2);
  });

  it('não considera a ausência da ordem uma confirmação nem uma autorização de reenvio', async () => {
    const listAccountTrades = vi.fn(() => [{ items: [] }]);
    const result = await copy.reconcileDelayedFill(client, intent, order.id, true, {
      fetchOrder: async () => {
        throw Object.assign(new Error('Not found'), { status: 404 });
      },
      listAccountTrades,
    });
    expect(result).toEqual({ ...pending, orderNotFound: true });
    expect(listAccountTrades).toHaveBeenCalledTimes(1);
  });

  it('exige comprovantes da carteira com as quantidades de cada transação após um 404', async () => {
    const debit = (fill: typeof first) => ({
      assetId: fill.assetId,
      type: 'TRADE',
      side: 'BUY',
      wallet,
      shares: fill.size,
      price: fill.price,
      amount: Number(fill.size) * Number(fill.price) + 0.025,
      transactionHash: fill.transactionHash,
    });
    const a = debit(first);
    const b = debit(second);
    const absent = { ...pending, orderNotFound: true };
    const lookup = (receipts: (typeof a)[], limited = false, side = 'buy') =>
      copy.reconcileDelayedFill(client, { ...intent, side }, order.id, true, {
        fetchOrder: async () => {
          throw Object.assign(new Error('Not found'), { status: 404 });
        },
        listAccountTrades: () => [
          {
            items: [
              first,
              second,
              {
                ...first,
                id: 'other',
                takerOrderId: 'other',
                transactionHash: '0x' + 'c'.repeat(64),
              },
            ],
          },
        ],
        listActivity: () => [{ items: [a] }, { items: receipts, limitReached: limited }],
      });
    expect(await lookup([a, b])).toEqual({
      status: 'confirmed',
      shares: 10,
      collateral: 4.96,
      orderId: order.id,
      executedAt: at + 6000,
      settlement: [first.transactionHash, second.transactionHash],
    });
    expect(await lookup([])).toEqual(absent);
    expect(await lookup([b], true)).toEqual(absent);
    expect(await lookup([b], false, 'sell')).toEqual(absent);
    for (const change of [
      { wallet: intent.entry.wallet },
      { assetId: '43' },
      { transactionHash: 'other' },
      { side: 'SELL' },
      { shares: '6' },
      { amount: 0 },
      { amount: 0.01, price: '0.0025' },
      { amount: 4.01 },
      { amount: 1.959999, price: '0.48' },
      { price: '0.90' },
    ])
      expect(await lookup([{ ...b, ...change }])).toEqual(absent);
    expect(await lookup([{ ...b, amount: 1.96 - Number.EPSILON }])).toMatchObject({
      status: 'confirmed',
    });
    expect(await lookup([{ ...a, amount: 6 }, b])).toEqual(absent);
    expect(await lookup([{ ...a, price: '0.48' }, b])).toEqual(absent);
  });

  it('confere o custo agregado das execuções de cada transação sem compensar débitos entre elas', async () => {
    const lookup = (amount: number) =>
      copy.reconcileDelayedFill(client, intent, order.id, true, {
        fetchOrder: async () => {
          throw Object.assign(new Error('Not found'), { status: 404 });
        },
        listAccountTrades: () => [
          { items: [first, { ...second, transactionHash: first.transactionHash }] },
        ],
        listActivity: () => [
          {
            items: [
              {
                assetId: first.assetId,
                type: 'TRADE',
                side: 'BUY',
                wallet,
                shares: 10,
                amount,
                transactionHash: first.transactionHash,
              },
            ],
          },
        ],
      });
    expect(await lookup(4.95)).toEqual({ ...pending, orderNotFound: true });
    expect(await lookup(4.97)).toMatchObject({ status: 'confirmed', shares: 10, collateral: 4.96 });
  });

  it('mantém pendentes duas ordens ausentes quando disputam o mesmo débito da carteira', async () => {
    const other = {
      ...first,
      id: 'other',
      takerOrderId: 'order-2',
      transactionHash: '0x' + 'A'.repeat(64),
    };
    const listActivity = vi.fn(() => [
      { items: [{ ...first, type: 'TRADE', wallet, shares: first.size, amount: 3.025 }] },
    ]);
    for (const orderId of [first.takerOrderId, other.takerOrderId]) {
      const result = await copy.reconcileDelayedFill(client, intent, orderId, true, {
        fetchOrder: async () => {
          throw Object.assign(new Error('Not found'), { status: 404 });
        },
        listAccountTrades: () => [{ items: [first] }, { items: [other] }],
        listActivity,
      });
      expect(result).toEqual({ status: 'pending-reconciliation', orderId, orderNotFound: true });
    }
    expect(listActivity).not.toHaveBeenCalled();
  });

  it('confere as páginas, ignora outra ordem do mesmo ativo e registra a compra e a taxa uma só vez', async () => {
    const result = await check([
      { items: [first, { ...first, id: 'extra', takerOrderId: 'another' }] },
      { items: [first, second] },
    ]);
    expect(result).toEqual({
      status: 'confirmed',
      orderId: order.id,
      shares: 10,
      collateral: 4.96,
      executedAt: at + 6000,
      settlement: [first.transactionHash, second.transactionHash],
    });
    const execute = vi.fn();
    const executor = {
      wallet,
      execute,
      recover: () => [
        { intent, result },
        { intent: { ...intent, entry: { ...intent.entry, id: 'another' } }, result },
      ],
      reconcileEntryCosts: (entries: unknown[]) =>
        costs.reconcileEntryCosts(client, entries, () => [
          {
            items: [first, second].map((row) => ({
              ...row,
              type: 'TRADE',
              wallet,
              timestamp: Date.parse(row.matchedAt),
              shares: Number(row.size),
              amount: Number(row.size) * Number(row.price) + 0.025,
            })),
          },
        ]),
    };
    let state = {
      settings: {},
      startedAt: null,
      entries: [],
      real: { requestedAt: null, entries: [] },
    };
    for (let i = 0; i < 2; i++) {
      state = await runtime.copyPositions({
        state,
        executor,
        profiles: new Map(),
        trades: [],
        allowBuy: false,
      });
      const snapshot = polymarketPaperStateSchema.parse({ revision: 1, state });
      const rows = pmEntries(snapshot.state);
      expect(snapshot.state?.real?.entries).toHaveLength(1);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id: order.id, entered: at + 6000, fee: 0.05, cost: 5.01 });
    }
    expect(execute).not.toHaveBeenCalled();
  });

  it.each([
    { status: 'MINED' },
    { status: 'FAILED' },
    { assetId: '43' },
    { traderSide: 'MAKER' },
    { side: 'SELL' },
    { transactionHash: '' },
    { matchedAt: '???' },
    { size: '5' },
    { price: 'NaN' },
    { id: '' },
    { takerOrderId: 'other' },
  ])('mantém pendente quando os dados não conferem %o', async (change) => {
    expect(await check([{ items: [{ ...first, ...change }, second] }])).toEqual(pending);
  });

  it('não presume execução com página limitada, repetição conflitante ou falha de rede', async () => {
    expect(await check([{ items: [first, second], limitReached: true }])).toEqual(pending);
    expect(await check([{ items: [first, second, { ...first, price: '0.51' }] }])).toEqual(pending);
    expect(
      await copy.reconcileDelayedFill(client, intent, order.id, true, {
        fetchOrder: async () => order,
        listAccountTrades: () => {
          throw new Error('timeout');
        },
      }),
    ).toEqual(pending);
  });

  it('não usa a busca por compras para outra ordem, ordem aberta, cancelada ou venda', async () => {
    const pages = [{ items: [first, second] }];
    for (const fields of [
      { id: 'other' },
      { side: 'SELL' },
      { assetId: '77' },
      { status: 'LIVE' },
      { status: 'CANCELLED' },
    ])
      expect(await check(pages, fields)).toEqual(pending);
    expect(await check(pages, {}, { ...intent, side: 'sell' })).toEqual(pending);
    expect(await check(pages, { status: 'CANCELLED', sizeMatched: '0' })).toEqual({
      status: 'rejected',
      code: 'ORDEM_CANCELADA_SEM_EXECUCAO',
    });
  });
});
