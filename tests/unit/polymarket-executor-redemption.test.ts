import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
// @ts-expect-error Executor modules run directly on the VPS.
import { redeemWinningEntries } from '../../apps/api/src/polymarket-executor-redemption.mjs';

const sdk = {
  redeemPositions: vi.fn(),
  fetchTransaction: vi.fn(),
  listPositions: vi.fn(),
  listActivity: vi.fn(),
  fetchTokenReferences: vi.fn(),
};

it('submits once and records the payout only when the confirmed transaction appears in wallet activity', async () => {
  const journal = await mkdtemp(join(tmpdir(), 'stakeframe-redeem-'));
  const client = { account: { wallet: '0x' + '1'.repeat(40) } };
  const conditionId = '0x' + '2'.repeat(64);
  const transactionHash = '0x' + '3'.repeat(64);
  const entries = [{ token: '42', orderId: 'one', shares: 5, stake: 3.5 }];
  sdk.listPositions.mockReturnValue({
    firstPage: async () => ({
      items: [
        {
          redeemable: true,
          tokenId: '42',
          conditionId,
          currentSize: '4.9999',
          currentPrice: '1',
          currentValue: '5',
        },
      ],
    }),
  });
  sdk.redeemPositions.mockResolvedValue({ transactionId: 'tx-one' });
  sdk.fetchTransaction.mockResolvedValue({ state: 'STATE_CONFIRMED', transactionHash });
  let walletCredited = false;
  sdk.listActivity.mockImplementation((_client, request) => ({
    firstPage: async () => ({
      items:
        request.conditionId && walletCredited
          ? [{ type: 'REDEEM', conditionId, transactionHash, timestamp: 123456, amount: '5' }]
          : [],
    }),
  }));
  try {
    await redeemWinningEntries(client, journal, entries, sdk);
    await redeemWinningEntries(client, journal, entries, sdk);
    expect(entries[0]).not.toHaveProperty('settledAt');
    walletCredited = true;
    await redeemWinningEntries(client, journal, entries, sdk);
    expect(sdk.redeemPositions).toHaveBeenCalledTimes(1);
    expect(entries[0]).toMatchObject({
      settledAt: 123456,
      received: 5,
      pnl: 1.5,
      redemptionTx: transactionHash,
    });
  } finally {
    await rm(journal, { recursive: true, force: true });
  }
});

const wallet = '0x' + '1'.repeat(40);
const conditionId = '0x' + '2'.repeat(64);
const transactionHash = '0x' + '3'.repeat(64);
const payment = { type: 'REDEEM', conditionId, transactionHash, timestamp: 123456, amount: '5' };

it('matches a split resolution by outcome and exact wallet proceeds even on a later page', async () => {
  await scenario(async ({ actions, entries, check }) => {
    Object.assign(entries[0]!, {
      side: 'NIP',
      shares: 8.049179,
      stake: 4.90999919,
      entryFees: 0.09573981,
    });
    actions.fetchTokenReferences.mockResolvedValue([
      { assetId: '42', resolved: true, conditionId, finalPrice: '0.5', outcomeIndex: 1 },
    ]);
    const credit = { ...payment, amount: '4.024589', outcome: 'NIP' };
    actions.listActivity.mockReturnValue({
      firstPage: async () => ({ items: [{ ...credit, outcome: 'G2' }], nextCursor: 'next' }),
      from: () => ({ firstPage: async () => ({ items: [credit, credit] }) }),
    } as ReturnType<typeof actions.listActivity>);
    await check({ submit: false });
    await check({ submit: false });
    expect(entries[0]).toMatchObject({
      received: 4.024589,
      pnl: expect.closeTo(-0.98115, 8),
      redemptionTx: transactionHash,
    });
    expect(actions.redeemPositions).not.toHaveBeenCalled();
  });
});

it('does not infer a split settlement from another outcome, stale or incomplete credit or an unresolved quote', async () => {
  await scenario(async ({ actions, entries, check }) => {
    Object.assign(entries[0]!, { side: 'NIP' });
    const reference = {
      assetId: '42',
      resolved: true,
      conditionId,
      finalPrice: '0.5',
      outcomeIndex: 1,
    };
    actions.fetchTokenReferences.mockResolvedValue([reference]);
    const credit = { ...payment, amount: '2.5', outcome: 'NIP' };
    actions.listActivity.mockReturnValue({
      firstPage: async () => ({
        items: [
          { ...credit, outcome: 'G2' },
          { ...credit, outcomeIndex: 0 },
          { ...credit, assetId: '43' },
          { ...credit, timestamp: 1 },
          { ...credit, amount: '2.2' },
          { ...credit, amount: '3' },
          { ...payment, amount: '2.5' },
        ],
      }),
    });
    await check({ submit: false });
    actions.fetchTokenReferences.mockResolvedValue([{ ...reference, resolved: false }]);
    actions.listActivity.mockReturnValue({ firstPage: async () => ({ items: [credit] }) });
    await check({ submit: false });
    expect(entries[0]).not.toHaveProperty('pnl');
  });
});

it('allocates one residual credit across the unsold shares and keeps previous sale proceeds', async () => {
  await scenario(async ({ actions, entries, check }) => {
    Object.assign(entries[0]!, { entryFees: 0.1, exit: { filled: 4.997, proceeds: 4.9 } });
    entries.push({ ...entries[0]!, orderId: 'two' });
    Object.assign(entries[1]!, { exit: { filled: 4.994, proceeds: 4.8 } });
    actions.listActivity.mockReturnValue({
      firstPage: async () => ({ items: [{ ...payment, amount: '0.009' }] }),
    });
    await check({ submit: false });
    expect(entries[0]).toMatchObject({
      received: expect.closeTo(4.903, 8),
      pnl: expect.closeTo(1.303, 8),
    });
    expect(entries[1]).toMatchObject({
      received: expect.closeTo(4.806, 8),
      pnl: expect.closeTo(1.206, 8),
    });
  });
});

async function scenario(
  run: (fixture: Awaited<ReturnType<typeof redemptionFixture>>) => Promise<void>,
) {
  const fixture = await redemptionFixture();
  try {
    await run(fixture);
  } finally {
    await rm(fixture.journal, { recursive: true, force: true });
  }
}

async function redemptionFixture() {
  const journal = await mkdtemp(join(tmpdir(), 'stakeframe-redeem-'));
  const entries = [{ token: '42', orderId: 'one', shares: 5, stake: 3.5, executedAt: 120000 }];
  const position = {
    redeemable: true,
    tokenId: '42',
    outcomeIndex: 0,
    conditionId,
    currentSize: '5',
    currentPrice: '1',
    currentValue: '5',
  };
  const actions = {
    redeemPositions: vi.fn().mockResolvedValue({ transactionId: 'tx-one' }),
    fetchTransaction: vi.fn().mockResolvedValue({ state: 'STATE_NEW', transactionHash }),
    listPositions: vi.fn(() => ({ firstPage: async () => ({ items: [position] }) })),
    listActivity: vi.fn((_client, _request) => ({
      firstPage: async () => ({ items: [] as (typeof payment)[] }),
    })),
    fetchTokenReferences: vi.fn(async () => [
      { assetId: '42', resolved: true, conditionId, finalPrice: '1', outcomeIndex: 0 },
    ]),
  };
  const observe = vi.fn();
  const check = (options: Record<string, unknown> = {}) =>
    redeemWinningEntries({ account: { wallet } }, journal, entries, actions, {
      observe,
      ...options,
    });
  return { actions, entries, journal, check, observe };
}

it('gives the platform time to redeem and rechecks the specific market before sending', async () => {
  await scenario(async ({ actions, entries, check }) => {
    const firstEligible = new Map();
    await check({ firstEligible, now: 200000 });
    await check({ firstEligible, now: 319999 });
    expect(actions.redeemPositions).not.toHaveBeenCalled();

    actions.listActivity.mockImplementation((_client, request) => ({
      firstPage: async () => ({ items: request.conditionId ? [payment] : [] }),
    }));
    await check({ firstEligible, now: 320000 });
    expect(actions.redeemPositions).not.toHaveBeenCalled();
    expect(entries[0]).toMatchObject({ redemptionTx: transactionHash, received: 5, pnl: 1.5 });
  });
});

it('uses the fallback after the grace period if the position is still eligible', async () => {
  await scenario(async ({ actions, check }) => {
    const firstEligible = new Map();
    await check({ firstEligible, now: 200000 });
    await check({ firstEligible, now: 320000 });
    expect(actions.redeemPositions).toHaveBeenCalledExactlyOnceWith(
      { account: { wallet } },
      { conditionId },
    );
  });
});

it.each([false, true])(
  'waits for a successful activity read (market-specific failure: %s)',
  async (scoped) => {
    await scenario(async ({ actions, check, observe }) => {
      actions.listActivity.mockImplementation((_client, request) => ({
        firstPage: async () => {
          if (Boolean(request.conditionId) === scoped) throw new Error('unavailable');
          return { items: [] };
        },
      }));
      await check();
      expect(actions.redeemPositions).not.toHaveBeenCalled();
      expect(observe).toHaveBeenCalledWith(
        scoped ? 'RESGATE_VERIFICACAO_FINAL_INDISPONIVEL' : 'RESGATE_HISTORICO_INDISPONIVEL',
      );
    });
  },
);

it('reconciles a later wallet payment when the original send has no transaction ID', async () => {
  await scenario(async ({ actions, entries, check, observe }) => {
    actions.redeemPositions.mockRejectedValueOnce(new Error('transport failed after submit'));
    await check();
    await check();
    expect(actions.redeemPositions).toHaveBeenCalledTimes(1);
    expect(observe).toHaveBeenCalledWith('RESGATE_ENVIO_SEM_IDENTIFICADOR');

    actions.listActivity.mockReturnValue({ firstPage: async () => ({ items: [payment] }) });
    await check({ submit: false });
    expect(actions.redeemPositions).toHaveBeenCalledTimes(1);
    expect(entries[0]).toMatchObject({ redemptionTx: transactionHash, received: 5 });
  });
});

it('conciles through the market history when the bulk token index is unavailable', async () => {
  await scenario(async ({ actions, entries, check, observe }) => {
    actions.fetchTokenReferences.mockRejectedValueOnce(new Error('index unavailable'));
    actions.listActivity.mockReturnValue({ firstPage: async () => ({ items: [payment] }) });
    await check();
    expect(observe).toHaveBeenCalledWith('RESGATE_REFERENCIAS_DE_MERCADO_INDISPONIVEIS');
    expect(actions.redeemPositions).not.toHaveBeenCalled();
    expect(entries[0]).toMatchObject({ redemptionTx: transactionHash, received: 5 });
  });
});

it('allows one replacement only after explicit rejection and keeps both attempts', async () => {
  await scenario(async ({ actions, check, observe, journal }) => {
    await check();
    actions.fetchTransaction.mockResolvedValue({ state: 'STATE_FAILED', transactionHash });
    await Promise.all([check(), check()]);
    await check();
    expect(actions.redeemPositions).toHaveBeenCalledTimes(2);
    expect(observe).toHaveBeenCalledWith('RESGATE_REJEITADO_PELO_RELAYER');
    expect((await readdir(journal)).filter((file) => file.endsWith('.redeem'))).toHaveLength(2);
  });
});

it('conciles multiple winning markets paid in the same on-chain transaction', async () => {
  await scenario(async ({ actions, entries, check }) => {
    const otherCondition = '0x' + '4'.repeat(64);
    entries.push({ token: '43', orderId: 'two', shares: 4, stake: 3, executedAt: 120000 });
    actions.fetchTokenReferences.mockResolvedValue([
      { assetId: '42', resolved: true, conditionId, finalPrice: '1', outcomeIndex: 0 },
      {
        assetId: '43',
        resolved: true,
        conditionId: otherCondition,
        finalPrice: '1',
        outcomeIndex: 0,
      },
    ]);
    actions.listActivity.mockReturnValue({
      firstPage: async () => ({
        items: [
          { ...payment, timestamp: 120001, amount: '1' },
          payment,
          { ...payment, conditionId: otherCondition, amount: '4' },
        ],
      }),
    });
    await check({ submit: false });
    expect(entries).toMatchObject([
      { redemptionTx: transactionHash, received: 5, pnl: 1.5 },
      { redemptionTx: transactionHash, received: 4, pnl: 1 },
    ]);
  });
});

it('conciles a Polymarket wallet redemption without resubmitting it', async () => {
  const journal = await mkdtemp(join(tmpdir(), 'stakeframe-redeem-'));
  const client = { account: { wallet: '0x' + '1'.repeat(40) } };
  const conditionId = '0x' + '2'.repeat(64);
  const transactionHash = '0x' + '3'.repeat(64);
  const entries = [
    { token: '42', orderId: 'one', shares: 5, stake: 3.5, executedAt: 120000 },
    { token: '43', orderId: 'two', shares: 5, stake: 3.5, executedAt: 120000 },
  ];
  const actions = {
    ...sdk,
    redeemPositions: vi.fn(),
    listActivity: vi.fn(() => ({
      firstPage: async () => ({
        items: [
          { type: 'REDEEM', conditionId, transactionHash, timestamp: 110000, amount: '5' },
          { type: 'REDEEM', conditionId, transactionHash, timestamp: 123456, amount: '5' },
        ],
      }),
    })),
    fetchTokenReferences: vi.fn(async () => [
      { assetId: '42', resolved: true, conditionId, finalPrice: '1' },
      { assetId: '43', resolved: true, conditionId, finalPrice: '0' },
    ]),
  };
  try {
    await redeemWinningEntries(client, journal, entries, actions, { submit: false });
    expect(actions.redeemPositions).not.toHaveBeenCalled();
    expect(entries[0]).toMatchObject({
      settledAt: 123456,
      received: 5,
      pnl: 1.5,
      redemptionTx: transactionHash,
    });
    expect(entries[1]).not.toHaveProperty('settledAt');
  } finally {
    await rm(journal, { recursive: true, force: true });
  }
});

it('reconciles an exact winner credit while a sale is pending and records it only once', async () => {
  await scenario(async ({ actions, check, entries }) => {
    const pendingSales = new Set(['42']);
    actions.listActivity.mockImplementation(() => ({
      firstPage: async () => ({ items: [payment] }),
    }));
    await check({ pendingSales });
    await check({ pendingSales });
    expect(entries[0]).toMatchObject({ redemptionTx: transactionHash, received: 5, pnl: 1.5 });
    expect(actions.redeemPositions).not.toHaveBeenCalled();
  });
});
it('keeps a pending sale unresolved when its payout exceeds the remaining tracked shares', async () => {
  await scenario(async ({ actions, check, entries }) => {
    actions.listActivity.mockImplementation(() => ({
      firstPage: async () => ({ items: [{ ...payment, amount: '6' }] }),
    }));
    await check({ pendingSales: new Set(['42']) });
    expect(entries[0]).not.toHaveProperty('pnl');
    expect(actions.redeemPositions).not.toHaveBeenCalled();
  });
});
