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
const terminalFailure = /^(?:STATE_)?(?:FAILED|INVALID)$/i;
const automaticRedemptionGrace = 120_000;
const readOptions = () => ({ signal: AbortSignal.timeout(5000) });
const paymentKey = (token, hash) => token + ':' + hash.toLowerCase();

async function walletRows(query, wallet) {
  const rows = [];
  let page = await query.firstPage();
  for (;;) {
    if (page.limitReached) throw new Error('Histórico incompleto');
    for (const row of page.items) {
      if (row.wallet && row.wallet.toLowerCase() !== wallet.toLowerCase())
        throw new Error('Carteira divergente');
      rows.push(row);
    }
    if (!page.nextCursor) return rows;
    page = await query.from(page.nextCursor).firstPage();
  }
}

async function readActivity(client, actions, conditionId, start) {
  const user = client.account.wallet;
  return walletRows(
    actions.listActivity(
      client,
      {
        user,
        type: ['REDEEM'],
        pageSize: 1000,
        conditionId,
        ...(start > 0 && { window: { start: new Date(start - 1000) } }),
      },
      readOptions(),
    ),
    user,
  );
}

function hasPositionPayment(row, conditionId, outcomeIndex, cutoff) {
  return (
    row.type === 'REDEEM' &&
    !row.isCombo &&
    Number(row.amount) > 0 &&
    hashPattern.test(row.transactionHash) &&
    row.timestamp >= cutoff &&
    row.conditionId?.toLowerCase() === conditionId.toLowerCase() &&
    (row.outcomeIndex === undefined ||
      outcomeIndex === undefined ||
      row.outcomeIndex === outcomeIndex)
  );
}

function findPositionPayments(activity, group, conditionId, outcomeIndex, price = 1) {
  const cutoff = Math.max(...group.map(({ entry }) => entry.executedAt ?? entry.at ?? 0));
  const { token, side } = group[0].entry;
  return activity
    .filter((row) => hasPositionPayment(row, conditionId, outcomeIndex, cutoff))
    .filter((row) => {
      const asset = row.assetId ?? row.tokenId;
      if (asset) return asset === token;
      if (row.outcomeIndex !== undefined && outcomeIndex !== undefined)
        return row.outcomeIndex === outcomeIndex;
      // For a split payout both outcomes may pay in the same transaction.
      // The SDK omits the token ID on REDEEM, so require a matching outcome.
      if (row.outcome && side)
        return row.outcome.trim().toLowerCase() === side.trim().toLowerCase();
      return price === 1;
    })
    .sort((a, b) => a.timestamp - b.timestamp);
}

function settlePayment(group, payment, price) {
  const shares = group.reduce((total, row) => total + row.shares, 0);
  const amount = Number(payment.amount);
  const expected = shares * price;
  if (
    !(shares > 0) ||
    !(price > 0 && price <= 1) ||
    !Number.isFinite(amount) ||
    amount <= 0 ||
    Math.abs(amount - expected) > 1.000001e-6 ||
    !Number.isSafeInteger(payment.timestamp) ||
    !hashPattern.test(payment.transactionHash) ||
    group.some(({ entry }) => payment.timestamp < (entry.executedAt ?? entry.at ?? 0))
  )
    return false;

  const payoutPerShare = amount / shares;
  for (const row of group) {
    const received = (row.entry.exit?.proceeds ?? 0) + row.shares * payoutPerShare;
    Object.assign(row.entry, {
      settledAt: payment.timestamp,
      settlementLoggedAt: Date.now(),
      received,
      pnl: received - row.entry.stake - (row.entry.entryFees ?? 0),
      redemptionTx: payment.transactionHash,
    });
  }
  return true;
}

function reconcilePosition(token, group, payments, used, observe, price = 1) {
  for (const payment of payments) {
    const key = paymentKey(token, payment.transactionHash);
    if (used.has(key) || !settlePayment(group, payment, price)) continue;
    used.add(key);
    observe('RESGATE_CREDITO_CONCILIADO');
    return true;
  }
  return false;
}

async function reconcileWalletRedemptions(client, groups, actions, activity, used, observe) {
  if (!activity.length) return;
  const assets = [...groups.keys()].filter((token) => /^\d{1,78}$/.test(token));
  for (let index = 0; index < assets.length; index += 50) {
    const references = await actions
      .fetchTokenReferences(client, { assetIds: assets.slice(index, index + 50) }, readOptions())
      .catch(() => {
        observe('RESGATE_REFERENCIAS_DE_MERCADO_INDISPONIVEIS');
        return [];
      });
    for (const reference of references) {
      const price = Number(reference.finalPrice);
      if (
        !reference.resolved ||
        !(price > 0 && price <= 1) ||
        !hashPattern.test(reference.conditionId)
      )
        continue;
      const group = groups.get(reference.assetId);
      if (!group) continue;
      const payments = findPositionPayments(
        activity,
        group,
        reference.conditionId,
        reference.outcomeIndex,
        price,
      );
      if (reconcilePosition(reference.assetId, group, payments, used, observe, price)) {
        groups.delete(reference.assetId);
      } else if (payments.length) {
        observe('RESGATE_CREDITO_EM_CONCILIACAO');
      }
    }
  }
}

async function readAttempt(filename) {
  const contents = await readFile(filename, 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (contents === null) return null;
  return JSON.parse(contents.trim().split('\n').at(-1));
}

async function checkAttempt(client, actions, record, token, group, used, observe) {
  if (!record.transactionId) {
    observe('RESGATE_ENVIO_SEM_IDENTIFICADOR');
    return false;
  }
  const result = await actions
    .fetchTransaction(client, { transactionId: record.transactionId }, readOptions())
    .catch(() => null);
  if (!result) {
    observe('RESGATE_STATUS_RELAYER_INDISPONIVEL');
    return false;
  }
  if (terminalFailure.test(result.state)) {
    observe('RESGATE_REJEITADO_PELO_RELAYER');
    return true;
  }
  if (
    !/^(?:STATE_)?CONFIRMED$/i.test(result.state ?? '') ||
    !hashPattern.test(result.transactionHash ?? '') ||
    !hashPattern.test(record.conditionId)
  )
    return false;
  const activity = await readActivity(client, actions, record.conditionId);
  const tracked = group.filter(({ entry }) => record.orderIds.includes(entry.orderId));
  if (
    !tracked.length ||
    !reconcilePosition(
      token,
      tracked,
      findPositionPayments(activity, tracked, record.conditionId).filter(
        (row) => row.transactionHash.toLowerCase() === result.transactionHash.toLowerCase(),
      ),
      used,
      observe,
    )
  )
    observe('RESGATE_CONFIRMADO_AGUARDANDO_CREDITO');
  return false;
}

async function submitRedemption(client, actions, filename, conditionId, group, observe) {
  const file = await open(filename, 'ax', 0o600).catch((error) => {
    if (error.code === 'EEXIST') return null;
    throw error;
  });
  if (!file) return;
  try {
    const orderIds = group.map(({ entry }) => entry.orderId);
    // A timeout after submission is ambiguous. Preserve the original attempt.
    await append(file, { status: 'submitting', orderIds, conditionId });
    try {
      const result = await actions.redeemPositions(client, { conditionId });
      if (typeof result.transactionId !== 'string' || !result.transactionId) {
        observe('RESGATE_ENVIO_SEM_IDENTIFICADOR');
        return;
      }
      await append(file, {
        status: 'submitted',
        orderIds,
        conditionId,
        transactionId: result.transactionId,
      });
      observe('RESGATE_ENVIADO_AO_RELAYER');
    } catch {
      observe('RESGATE_ENVIO_SEM_CONFIRMACAO');
    }
  } finally {
    await file.close();
  }
}

export async function redeemWinningEntries(
  client,
  journal,
  entries,
  actions = redemptionActions,
  {
    submit = true,
    firstEligible,
    pendingSales = new Set(),
    now = Date.now(),
    observe = () => {},
  } = {},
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
  for (const token of firstEligible?.keys() ?? []) {
    if (!groups.has(token)) firstEligible.delete(token);
  }
  if (!groups.size) return;
  const used = new Set(
    entries.flatMap((entry) =>
      hashPattern.test(entry.redemptionTx) ? [paymentKey(entry.token, entry.redemptionTx)] : [],
    ),
  );
  // Reconcile wallet-side redemptions before looking for positions still held.
  let activity;
  try {
    const earliest = Math.min(
      ...[...groups.values()].flatMap((group) =>
        group.map(({ entry }) => entry.executedAt ?? entry.at ?? 0),
      ),
    );
    activity = await readActivity(client, actions, undefined, earliest);
  } catch {
    observe('RESGATE_HISTORICO_INDISPONIVEL');
    return;
  }
  try {
    await reconcileWalletRedemptions(client, groups, actions, activity, used, observe);
  } catch {
    observe('RESGATE_REFERENCIAS_DE_MERCADO_INDISPONIVEIS');
  }
  if (!groups.size) return;
  await mkdir(journal, { recursive: true, mode: 0o700 });
  let positions;
  for (const [token, group] of groups) {
    const id = createHash('sha256')
      .update(JSON.stringify([client.account.wallet.toLowerCase(), token]))
      .digest('hex');
    const initialFile = join(journal, id + '.redeem');
    const retryFile = join(journal, id + '-2.redeem');
    let filename = initialFile;
    try {
      const retry = await readAttempt(retryFile);
      const record = retry ?? (await readAttempt(initialFile));
      if (record) {
        const failed = await checkAttempt(client, actions, record, token, group, used, observe);
        if (!failed || retry) continue;
        filename = retryFile;
      }
    } catch {
      observe('RESGATE_REGISTRO_OU_CONSULTA_INDISPONIVEL');
      continue;
    }
    if (!submit) continue;
    try {
      positions ??= await walletRows(
        actions.listPositions(
          client,
          { user: client.account.wallet, status: PositionStatus.Redeemable, pageSize: 1000 },
          readOptions(),
        ),
        client.account.wallet,
      );
    } catch {
      observe('RESGATE_POSICOES_INDISPONIVEIS');
      return;
    }
    const position = positions.find(
      (row) =>
        row.redeemable && (row.assetId ?? row.tokenId) === token && Number(row.currentPrice) === 1,
    );
    const shares = group.reduce((sum, row) => sum + row.shares, 0);
    if (
      !position ||
      !/^0x[\da-f]{64}$/i.test(position.conditionId) ||
      !(Number(position.currentSize) + positionPrecision >= shares) ||
      (pendingSales.has(token.toLowerCase()) &&
        Math.abs(Number(position.currentSize) - shares) > positionPrecision) ||
      !(Number(position.currentValue) > 0)
    ) {
      firstEligible?.delete(token);
      continue;
    }
    // Give the platform's own auto-redemption a chance to settle before sending.
    if (firstEligible) {
      const since = firstEligible.get(token) ?? now;
      firstEligible.set(token, since);
      if (now - since < automaticRedemptionGrace) continue;
    }
    let payments;
    try {
      payments = findPositionPayments(
        await readActivity(client, actions, position.conditionId),
        group,
        position.conditionId,
        position.outcomeIndex,
      );
    } catch {
      observe('RESGATE_VERIFICACAO_FINAL_INDISPONIVEL');
      continue;
    }
    if (payments.length) {
      if (!reconcilePosition(token, group, payments, used, observe)) {
        observe('RESGATE_CREDITO_EM_CONCILIACAO');
      }
      continue;
    }
    await submitRedemption(client, actions, filename, position.conditionId, group, observe);
    break;
  }
}
