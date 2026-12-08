import { expect, it, vi } from 'vitest';
// @ts-expect-error Executor modules run directly on the VPS.
import { syncBankrollMovements } from '../../apps/api/src/polymarket-executor-bankroll.mjs';

const wallet = '0x' + '1'.repeat(40);
const client = { account: { wallet } };
const cutoff = Date.parse('2026-12-08T13:40:00Z');
const deposit = {
  type: 'DEPOSIT',
  timestamp: cutoff + 1000,
  transactionHash: '0x' + 'a'.repeat(64),
  amount: '25.125',
};
const withdrawal = {
  type: 'WITHDRAWAL',
  timestamp: cutoff + 2000,
  transactionHash: '0x' + 'b'.repeat(64),
  amount: '4.50',
};

it('preserves the baseline and imports confirmed cash movements once across pages and runs', async () => {
  const baseline = {
    initial: 423.12,
    movements: [],
  };
  const read = vi.fn(async function* () {
    yield { items: [withdrawal, { ...deposit, timestamp: cutoff - 1, amount: '423.122476' }] };
    yield {
      items: [deposit, { ...deposit, transactionHash: deposit.transactionHash.toUpperCase() }],
    };
  });
  const first = await syncBankrollMovements(
    client,
    baseline,
    { now: cutoff + 5000, from: cutoff },
    read,
  );
  expect(first.initial).toBe(423.12);
  expect(first.sync).toEqual({ wallet, from: cutoff, checkedAt: cutoff + 5000 });
  expect(first.movements).toMatchObject([
    { kind: 'deposit', amount: 25.125, at: deposit.timestamp },
    { kind: 'withdrawal', amount: 4.5, at: withdrawal.timestamp },
  ]);
  expect(read).toHaveBeenCalledWith(
    client,
    expect.objectContaining({
      user: wallet,
      type: ['DEPOSIT', 'WITHDRAWAL'],
      window: { start: new Date(cutoff) },
    }),
    expect.anything(),
  );
  const again = await syncBankrollMovements(client, first, { now: cutoff + 60_000 }, read);
  expect(again.movements).toEqual(first.movements);
});

it('starts after the last manual entry to avoid importing the same movement twice', async () => {
  const manual = { id: 'manual', kind: 'deposit', amount: 25.125, at: cutoff + 1500 };
  const read = vi.fn(async function* () {
    yield { items: [deposit, withdrawal] };
  });
  const synced = await syncBankrollMovements(
    client,
    { initial: 423.12, movements: [manual] },
    { now: cutoff + 5000, from: cutoff },
    read,
  );

  expect(synced.sync.from).toBe(manual.at + 1);
  expect(synced.movements).toMatchObject([manual, { kind: 'withdrawal', amount: 4.5 }]);
});

it('retries a failed page from the original starting point and stops if the wallet changes', async () => {
  const baseline = { initial: 423.12, movements: [] };
  const failing = vi.fn(async function* () {
    yield { items: [deposit] };
    throw new Error('next page unavailable');
  });
  const partial = await syncBankrollMovements(client, baseline, { now: cutoff }, failing);
  expect(partial.sync).toEqual({ wallet, from: cutoff, issue: 'unavailable' });
  expect(partial.movements).toEqual([]);
  const readable = vi.fn(async function* () {
    yield { items: [deposit] };
  });
  const recovered = await syncBankrollMovements(
    client,
    partial,
    { now: cutoff + 60_000 },
    readable,
  );
  expect(recovered.sync).toEqual({ wallet, from: cutoff, checkedAt: cutoff + 60_000 });
  expect(recovered.movements).toHaveLength(1);
  const other = { account: { wallet: '0x' + '2'.repeat(40) } };
  const changed = await syncBankrollMovements(
    other,
    recovered,
    { now: cutoff + 120_000 },
    readable,
  );
  expect(changed.sync.issue).toBe('wallet-changed');
  expect(changed.movements).toEqual(recovered.movements);
  expect(readable).toHaveBeenCalledTimes(1);
});
