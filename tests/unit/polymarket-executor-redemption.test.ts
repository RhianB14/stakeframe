import { mkdtemp, rm } from 'node:fs/promises';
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
          ? [{ type: 'REDEEM', transactionHash, timestamp: 123456, amount: '5' }]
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
