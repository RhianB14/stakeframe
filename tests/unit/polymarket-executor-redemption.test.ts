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
};

it('submits once and records the payout only when the confirmed transaction appears in wallet activity', async () => {
  const journal = await mkdtemp(join(tmpdir(), 'stakeframe-redeem-'));
  const client = { account: { wallet: '0x' + '1'.repeat(40) } };
  const conditionId = '0x' + '2'.repeat(64);
  const transactionHash = '0x' + '3'.repeat(64);
  const entries = [{ token: '42', orderId: 'one', shares: 5, stake: 3.5 }];
  const resolutions = new Map([['42', { payout: 1 }]]);
  sdk.listPositions.mockReturnValue({
    firstPage: async () => ({
      items: [
        { redeemable: true, tokenId: '42', conditionId, currentSize: '5', currentValue: '5' },
      ],
    }),
  });
  sdk.redeemPositions.mockResolvedValue({ transactionId: 'tx-one' });
  sdk.fetchTransaction.mockResolvedValue({ state: 'STATE_CONFIRMED', transactionHash });
  sdk.listActivity
    .mockReturnValueOnce({ firstPage: async () => ({ items: [] }) })
    .mockReturnValueOnce({
      firstPage: async () => ({
        items: [{ type: 'REDEEM', transactionHash, timestamp: 123456, amount: '5' }],
      }),
    });
  try {
    await redeemWinningEntries(client, journal, entries, resolutions, sdk);
    await redeemWinningEntries(client, journal, entries, resolutions, sdk);
    expect(entries[0]).not.toHaveProperty('settledAt');
    await redeemWinningEntries(client, journal, entries, resolutions, sdk);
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
