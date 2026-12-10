import { expect, it, vi } from 'vitest';
// @ts-expect-error Executor modules run directly on the VPS.
import { readTradingBalances } from '../../apps/api/src/polymarket-executor-wallet.mjs';

const wallet = '0x' + 'a'.repeat(40);
const client = { account: { wallet } };
const checkedAt = 1_797_210_000_000;
const readCollateral = async () => ({
  balance: 100_000_000n,
  allowances: { exchange: 80_000_000n },
});
const readPositions = vi.fn(async () => ({ wallet, value: '37.50' }));

it('desconta reservas de compra apenas do saldo disponível e soma todo o caixa ao portfólio', async () => {
  const buy = { id: 'buy', side: 'BUY', originalSize: '20', sizeMatched: '10', price: '0.60' };
  const sell = { ...buy, id: 'sell', side: 'SELL' };
  const readOpenOrders = vi.fn(async function* () {
    yield { items: [buy, sell] };
    yield { items: [buy, { ...buy, id: 'other', originalSize: '14' }] };
  });

  await expect(
    readTradingBalances(client, { readCollateral, readPositions, readOpenOrders, checkedAt }),
  ).resolves.toEqual({ checkedAt, available: 71.6, portfolio: 137.5, positionsValue: 37.5 });
  expect(readPositions).toHaveBeenCalledWith(
    client,
    { user: wallet },
    { signal: expect.anything() },
  );
  expect(readOpenOrders).toHaveBeenCalledWith(client, {}, { signal: expect.anything() });
});

it('distingue uma consulta incompleta de um saldo zero', async () => {
  const noOrders = async function* () {
    yield { items: [] };
  };
  const failingOrders = async function* () {
    yield { items: [] };
    throw new Error('página indisponível');
  };
  const failingPositions = async () => {
    throw new Error('consulta indisponível');
  };
  await expect(
    readTradingBalances(client, {
      readCollateral,
      readPositions,
      readOpenOrders: failingOrders,
      checkedAt,
    }),
  ).resolves.toEqual({ checkedAt, available: null, portfolio: 137.5, positionsValue: 37.5 });
  await expect(
    readTradingBalances(client, {
      readCollateral,
      readPositions: failingPositions,
      readOpenOrders: noOrders,
      checkedAt,
    }),
  ).resolves.toEqual({ checkedAt, available: 80, portfolio: null, positionsValue: null });
  await expect(
    readTradingBalances(client, {
      readCollateral: async () => ({ balance: 0n, allowances: {} }),
      readPositions: async () => ({ wallet, value: '0' }),
      readOpenOrders: noOrders,
      checkedAt,
    }),
  ).resolves.toEqual({ checkedAt, available: 0, portfolio: 0, positionsValue: 0 });
});

it('rejeita posições retornadas para outra carteira', async () => {
  await expect(
    readTradingBalances(client, {
      readCollateral,
      readPositions: async () => ({ wallet: '0x' + 'b'.repeat(40), value: '10' }),
      readOpenOrders: async function* () {
        yield { items: [] };
      },
      checkedAt,
    }),
  ).resolves.toEqual({ checkedAt, available: 80, portfolio: null, positionsValue: null });
});
