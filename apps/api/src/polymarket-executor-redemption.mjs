import { createHash } from 'node:crypto';
import { mkdir, open, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  fetchTokenReferences,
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
const redemptionActions = {
  fetchTokenReferences,
  fetchTransaction,
  listActivity,
  listPositions,
  redeemPositions,
};

const hashPattern = /^0x[\da-f]{64}$/i;

function settlePayment(group, payment) {
  const shares = group.reduce((total, row) => total + row.shares, 0);
  const amount = Number(payment.amount);
  if (
    !shares ||
    !Number.isFinite(amount) ||
    amount <= 0 ||
    amount + positionPrecision < shares ||
    !Number.isSafeInteger(payment.timestamp) ||
    !hashPattern.test(payment.transactionHash) ||
    group.some(({ entry }) => payment.timestamp < (entry.executedAt ?? entry.at ?? 0))
  )
    return false;

  const payoutPerShare = Math.min(1, amount / shares);
  for (const row of group) {
    const received = (row.entry.exit?.proceeds ?? 0) + row.shares * payoutPerShare;
    Object.assign(row.entry, {
      settledAt: payment.timestamp,
      settlementLoggedAt: Date.now(),
      received,
      pnl: received - row.entry.stake,
      redemptionTx: payment.transactionHash,
    });
  }
  return true;
}

async function reconcileWalletRedemptions(client, entries, groups, actions) {
  const options = () => ({ signal: AbortSignal.timeout(5000) });
  const activity = await actions
    .listActivity(
      client,
      {
        user: client.account.wallet,
        type: ['REDEEM'],
        pageSize: 1000,
      },
      options(),
    )
    .firstPage();
  const used = new Set(entries.map((entry) => entry.redemptionTx?.toLowerCase()).filter(Boolean));
  const payments = activity.items.filter(
    (row) =>
      row.type === 'REDEEM' &&
      !row.isCombo &&
      !used.has(row.transactionHash?.toLowerCase()) &&
      Number(row.amount) > 0 &&
      hashPattern.test(row.transactionHash),
  );
  if (!payments.length) return;

  const assets = [...groups.keys()].filter((token) => /^\d{1,78}$/.test(token));
  for (let index = 0; index < assets.length; index += 50) {
    const references = await actions.fetchTokenReferences(
      client,
      { assetIds: assets.slice(index, index + 50) },
      options(),
    );
    for (const reference of references) {
      if (!reference.resolved || Number(reference.finalPrice) !== 1) continue;
      const group = groups.get(reference.assetId);
      if (!group) continue;
      const cutoff = Math.max(...group.map(({ entry }) => entry.executedAt ?? entry.at ?? 0));
      const payment = payments.find(
        (row) =>
          row.timestamp >= cutoff &&
          row.conditionId?.toLowerCase() === reference.conditionId.toLowerCase() &&
          !used.has(row.transactionHash.toLowerCase()) &&
          (row.outcomeIndex === undefined || row.outcomeIndex === reference.outcomeIndex),
      );
      if (payment && settlePayment(group, payment)) {
        groups.delete(reference.assetId);
        used.add(payment.transactionHash.toLowerCase());
      }
    }
  }
}

export async function redeemWinningEntries(
  client,
  journal,
  entries,
  actions = redemptionActions,
  { submit = true } = {},
) {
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
  // Reconcile wallet-side redemptions before looking for positions still held.
  try {
    await reconcileWalletRedemptions(client, entries, groups, actions);
  } catch {
    console.warn('ATIVIDADE_DE_RESGATE_INDISPONIVEL');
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
      if (payment) settlePayment(tracked, payment);
      continue;
    }
    if (!submit) continue;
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
      await append(file, {
        status: 'submitted',
        orderIds,
        conditionId: position.conditionId,
        transactionId: result.transactionId,
      });
    } finally {
      await file.close();
    }
    break;
  }
}
