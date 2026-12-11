import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
// @ts-expect-error Executor modules run directly on the VPS.
import * as cleanupModule from '../../apps/api/src/polymarket-executor-loss-cleanup.mjs';
const { cleanupResolvedLosses, createLossSweep } = cleanupModule;

const wallet = '0x' + '1'.repeat(40);
let journal: string;
beforeEach(async () => {
  journal = await mkdtemp(join(tmpdir(), 'loss-'));
});
afterEach(async () => {
  await rm(journal, { recursive: true, force: true });
});

type Call = { to: string; data: string; value: bigint };
function market(n: number) {
  const conditionId = '0x' + (n * 256).toString(16).padStart(64, '0');
  const assetId = String(n * 256 + 1);
  return {
    conditionId,
    assetId,
    tokenId: assetId,
    oppositeAssetId: String(n * 256),
    wallet,
    redeemable: true,
    status: 'REDEEMABLE',
    outcomeIndex: 1,
    currentPrice: '0',
    currentValue: '0.00',
    currentSize: '5',
    negativeRisk: false,
  };
}
function fixture(count = 1) {
  const rows = Array.from({ length: count }, (_, i) => market(i + 1));
  const held = [...rows];
  const refs = rows.map((p) => ({
    ...p,
    resolved: true,
    closed: true,
    finalPrice: '0',
    negRisk: false,
    module: 'binary',
  }));
  const client = {
    account: { wallet, walletType: 3, signer: '0x' + '2'.repeat(40) },
    signer: { signTypedData: vi.fn(async () => 'signature') },
  };
  const state = {
    balance: 5000000n,
    num: 0n,
    den: 1n,
    limit: false,
    tamper: false,
    fail: false,
    relayer: 'STATE_CONFIRMED',
  };
  const rpc = {
    multicall: vi.fn(async ({ contracts }: { contracts: { functionName: string }[] }) =>
      contracts.map(({ functionName }) => ({
        result: (
          {
            balanceOf: state.balance,
            getCollectionId: '0x' + 'a'.repeat(64),
            payoutNumerators: state.num,
            payoutDenominator: state.den,
            getResult: [1000000n, state.num],
          } as Record<string, unknown>
        )[functionName],
      })),
    ),
  };
  const actions = {
    listPositions: vi.fn(async function* (_client: unknown, { status }: { status: string }) {
      const items = status === 'REDEEMABLE_LOST' ? rows : held;
      yield { items: items.slice(0, 1) };
      yield { items: items.slice(1), limitReached: state.limit };
    }),
    fetchTokenReferences: vi.fn(async () => refs),
    fetchTransaction: vi.fn(async () => ({ state: state.relayer })),
    prepareGaslessTransaction: vi.fn(async function* (
      _client: unknown,
      { calls }: { calls: Call[] },
    ) {
      yield { kind: 'requestAddress' };
      yield {
        kind: 'signGaslessTypedData',
        payload: {
          primaryType: 'Batch',
          domain: { name: 'DepositWallet', version: '1', chainId: 137, verifyingContract: wallet },
          message: {
            wallet,
            calls: calls.map((c) => ({
              target: c.to,
              value: state.tamper ? 1n : 0n,
              data: c.data,
            })),
          },
        },
      };
      if (state.fail) throw Error('Timeout');
      return { transactionId: 'test' };
    }),
  };
  const check = (options: Record<string, unknown> = {}) =>
    cleanupResolvedLosses(client, journal, { actions, rpc, submit: true, ...options });
  return { client, rows, refs, held, rpc, actions, state, check };
}

it('selects only confirmed zero payouts, caps each batch and persists reservations across polls', async () => {
  const { check, actions, client } = fixture(10);
  expect(await check({ submit: false })).toMatchObject({ count: 10, selected: 8 });
  expect(client.signer.signTypedData).not.toHaveBeenCalled();
  expect(await readdir(journal)).toHaveLength(0);
  expect(await check()).toMatchObject({ selected: 8 });
  expect(await check()).toMatchObject({ selected: 2 });
  expect(await check()).toMatchObject({ selected: 0 });
  expect(client.signer.signTypedData).toHaveBeenCalledTimes(2);
  expect(await readdir(journal)).toHaveLength(10);
  const call = actions.prepareGaslessTransaction.mock.calls[1]![1].calls[0]!;
  expect(call.data.slice(0, 10)).toBe('0xd217a3cc');
  expect(call.value).toBe(0n);
});

it('avoids loading the whole portfolio when there are no losses', async () => {
  const { check, actions, rpc } = fixture(0);
  expect(await check()).toEqual({ count: 0, selected: 0 });
  expect(actions.listPositions).toHaveBeenCalledTimes(1);
  expect(rpc.multicall).not.toHaveBeenCalled();
});

it('checks the token-specific V2 result and never redeems the opposing side', async () => {
  const { refs, check, state, actions } = fixture();
  refs[0]!.module = 'binary';

  state.num = 500000n;
  expect((await check()).selected).toBe(0);
  state.num = 0n;
  expect(await check()).toMatchObject({ selected: 1 });
  const calls = actions.prepareGaslessTransaction.mock.calls[0]![1].calls;
  expect(calls).toHaveLength(1);
  expect(calls[0]!.data.slice(0, 10)).toBe('0xd217a3cc');
  expect(calls[0]!.data.endsWith('00000000004c4b40')).toBe(true);
});

it('blocks open markets, nonzero payouts, ambiguous references, pending sales and mixed holdings', async () => {
  const { check, held, refs, rows, client } = fixture(10);
  refs[0]!.resolved = false;
  refs[1]!.finalPrice = '';
  refs[2]!.finalPrice = '0.5';
  refs[3]!.conditionId = refs[2]!.conditionId;
  rows[4]!.currentValue = '0.01';
  rows[5]!.status = 'OPEN';
  rows[6]!.redeemable = false;
  held.push({ ...rows[7]!, assetId: rows[7]!.oppositeAssetId });
  refs[8]!.module = 'unknown';
  expect((await check({ pending: new Set([rows[9]!.assetId]) })).selected).toBe(0);
  expect(client.signer.signTypedData).not.toHaveBeenCalled();
});

it('rejects incomplete pages, foreign wallets and altered relayer calls before signing', async () => {
  const { check, rows, state, client } = fixture();
  state.limit = true;
  await expect(check()).rejects.toThrow('incompletas');
  state.limit = false;
  rows[0]!.wallet = 'other';
  await expect(check()).rejects.toThrow('divergentes');
  rows[0]!.wallet = wallet;
  state.tamper = true;
  await expect(check()).rejects.toThrow('divergente');
  expect(client.signer.signTypedData).not.toHaveBeenCalled();
  expect(await readdir(journal)).toHaveLength(0);
});

it.each([false, true])(
  'only redeems the losing CTF index and verifies the underlying token (negative risk %s)',
  async (neg) => {
    const { check, state, actions, refs, rows } = fixture();
    const id = neg
      ? '77034931189915190469348374513723709234127467102479328490205562703491969282931'
      : '73405919878735578098798534072416476704854967933544063048163216628661137041010';
    Object.assign(refs[0]!, { module: 'v1_ctf', negRisk: neg });
    rows[0]!.negativeRisk = neg;
    expect((await check()).selected).toBe(0);
    for (const row of [rows[0]!, refs[0]!]) Object.assign(row, { assetId: id, tokenId: id });
    state.den = 0n;
    expect((await check()).selected).toBe(0);
    state.den = 1n;
    state.num = 1n;
    expect((await check()).selected).toBe(0);
    state.num = 0n;
    state.balance = 0n;
    expect((await check()).selected).toBe(0);
    state.balance = 1n;
    expect((await check()).selected).toBe(1);
    const call = actions.prepareGaslessTransaction.mock.calls[0]![1].calls[0]!;
    expect(call.to.toLowerCase()).toBe('0x4d97dcd97ec945f40cf65f87097ace5ea0476045');
    expect(call.data.slice(0, 10)).toBe('0x01b7037c');
    expect(call.data.slice(-128)).toBe('1'.padStart(64, '0') + '2'.padStart(64, '0'));
  },
);

it('does not repeat an ambiguous send or a concurrent batch', async () => {
  const { check, state, client } = fixture();
  state.fail = true;
  await Promise.allSettled([check(), check()]);
  expect((await check()).selected).toBe(0);
  expect(client.signer.signTypedData).toHaveBeenCalledTimes(1);
});
it('allows one isolated retry only on a terminal failure', async () => {
  const { check, state, client } = fixture(2);
  await check();
  state.relayer = 'STATE_PENDING';
  expect((await check()).selected).toBe(0);
  state.relayer = 'STATE_FAILED';
  expect((await check()).selected).toBe(1);
  expect((await check()).selected).toBe(1);
  expect((await check()).selected).toBe(0);
  expect(client.signer.signTypedData).toHaveBeenCalledTimes(3);
});
it('is opt-in per wallet and continues without live bets, with no overlapping scans', async () => {
  const { client } = fixture();
  const config = join(journal, 'loss-cleanup');
  const observe = vi.fn();
  const cleanup = vi.fn(async () => ({ selected: 0, count: 0 }));
  const sweep = createLossSweep(config, journal, cleanup);
  const run = (now: number) => sweep(client, new Set(), now, observe);
  await run(0);
  await writeFile(config, JSON.stringify({ wallet: 'other' }));
  await run(300000);
  expect(observe).toHaveBeenCalledWith('LIMPEZA_CARTEIRA_DIVERGENTE');
  expect(cleanup).not.toHaveBeenCalled();
  await writeFile(config, JSON.stringify({ wallet }));
  await Promise.all([run(600000), run(600000)]);
  await run(600001);
  expect(cleanup).toHaveBeenCalledTimes(1);
  expect(cleanup).toHaveBeenCalledWith(client, journal, expect.objectContaining({ submit: true }));
});
