import { createHash } from 'node:crypto';
import { mkdir, open, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  fetchTransaction,
  listActivity,
  listPositions,
  PositionStatus,
  redeemPositions,
} from '@polymarket/client/actions';

async function append(file, record) {
  await file.writeFile(JSON.stringify(record) + '\n');
  await file.sync();
}

const positionPrecision = 0.0001;
const redemptionActions = { fetchTransaction, listActivity, listPositions, redeemPositions };

export async function redeemWinningEntries(client, journal, entries, actions = redemptionActions) {
  const groups = new Map();
  for (const entry of entries) {
    if (entry.pnl !== undefined) continue;
    const shares = entry.shares - (entry.exit?.filled ?? 0);
    if (shares <= 0) continue;
    const group = groups.get(entry.token) ?? [];
    group.push({ entry, shares });
    groups.set(entry.token, group);
  }
  if (!groups.size) return;
  await mkdir(journal, { recursive: true, mode: 0o700 });
  let positions;
  for (const [token, group] of groups) {
    const id = createHash('sha256')
      .update(JSON.stringify([client.account.wallet.toLowerCase(), token]))
      .digest('hex');
    const filename = join(journal, id + '.redeem');
    const records = await readFile(filename, 'utf8').catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (records !== null) {
      const record = records.trim().split('\n').filter(Boolean).map(JSON.parse).at(-1);
      if (!record?.transactionId) continue;
      const result = await actions
        .fetchTransaction(
          client,
          { transactionId: record.transactionId },
          {
            signal: AbortSignal.timeout(5000),
          },
        )
        .catch(() => null);
      if (
        !/^(?:STATE_)?CONFIRMED$/i.test(result?.state ?? '') ||
        !/^0x[\da-f]{64}$/i.test(result.transactionHash ?? '')
      )
        continue;
      const activity = await actions
        .listActivity(
          client,
          {
            user: client.account.wallet,
            type: ['REDEEM'],
            conditionId: record.conditionId,
          },
          { signal: AbortSignal.timeout(5000) },
        )
        .firstPage()
        .catch(() => null);
      const payment = activity?.items.find(
        (row) =>
          row.type === 'REDEEM' &&
          row.transactionHash.toLowerCase() === result.transactionHash.toLowerCase(),
      );
      const tracked = group.filter(({ entry }) => record.orderIds.includes(entry.orderId));
      const trackedShares = tracked.reduce((sum, row) => sum + row.shares, 0);
      const actualPayout = Number(payment?.amount);
      if (!payment || !(actualPayout > 0) || actualPayout + positionPrecision < trackedShares)
        continue;
      const payoutPerShare = Math.min(1, actualPayout / trackedShares);
      const settledAt = payment.timestamp;
      for (const { entry, shares } of tracked) {
        const received = (entry.exit?.proceeds ?? 0) + shares * payoutPerShare;
        Object.assign(entry, {
          settledAt,
          received,
          pnl: received - entry.stake,
          redemptionTx: result.transactionHash,
        });
      }
      continue;
    }
    positions ??= (
      await actions
        .listPositions(
          client,
          { user: client.account.wallet, status: PositionStatus.Redeemable, pageSize: 1000 },
          {
            signal: AbortSignal.timeout(5000),
          },
        )
        .firstPage()
    ).items;
    const position = positions.find(
      (row) => row.redeemable && row.tokenId === token && Number(row.currentPrice) === 1,
    );
    const shares = group.reduce((sum, row) => sum + row.shares, 0);
    if (
      !position ||
      !/^0x[\da-f]{64}$/i.test(position.conditionId) ||
      !(Number(position.currentSize) + positionPrecision >= shares) ||
      !(Number(position.currentValue) > 0)
    )
      continue;
    const file = await open(filename, 'ax', 0o600).catch((error) => {
      if (error.code === 'EEXIST') return null;
      throw error;
    });
    if (!file) continue;
    try {
      const orderIds = group.map(({ entry }) => entry.orderId);
      // A timeout after submission is ambiguous. Preserve the original attempt.
      await append(file, { status: 'submitting', orderIds });
      const result = await actions.redeemPositions(client, { conditionId: position.conditionId });
      await append(file, { status: 'submitted', orderIds, transactionId: result.transactionId });
    } finally {
      await file.close();
    }
    break;
  }
}
