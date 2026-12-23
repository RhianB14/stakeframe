import { AssetType, WalletType } from '@polymarket/client';
import {
  cancelOrder,
  fetchBalanceAllowance,
  fetchOrder,
  listOpenOrders,
  listWalletOpenOrders,
  listAccountTrades,
  listActivity,
} from '@polymarket/client/actions';
import {
  confirmMarketOrderFill,
  executeMarketOrder,
  readMarketOrderAttempt,
} from './polymarket-executor-orders.mjs';

export async function executeCopyIntent(client, journal, intent, preparedTick) {
  const previous = await readMarketOrderAttempt(client, journal, intent.id).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!previous && preparedTick?.unavailable) return { status: 'preflight-unavailable' };
  const attempt =
    previous ?? (await executeMarketOrder(client, journal, intent, preparedTick?.value));
  return reconcileCopyIntent(client, intent, attempt);
}

export async function reconcileCopyIntent(client, intent, attempt) {
  const fill = await readOrderFill(client, intent, attempt);
  if (intent.closeReason !== 'auto-sell-999' || fill.status !== 'confirmed' || fill.creditVerified)
    return fill;
  return confirmSaleProceeds(client, intent, fill);
}

export async function confirmSaleProceeds(client, intent, fill, readActivity = listActivity) {
  const pending = { status: 'pending-reconciliation', orderId: fill.orderId };
  const hashes = new Set((fill.settlement ?? []).map((hash) => hash.toLowerCase()));
  if (!hashes.size || !Number.isFinite(intent.attemptedAt)) return pending;
  const matched = new Set();
  let shares = 0;
  let collateral = 0;
  const rows = readActivity(
    client,
    {
      user: client.account.wallet,
      type: ['TRADE'],
      side: 'SELL',
      pageSize: 100,
      window: { start: new Date(intent.attemptedAt - 60_000) },
    },
    { signal: AbortSignal.timeout(5000) },
  );
  for await (const page of rows) {
    for (const row of page.items) {
      const hash = row.transactionHash?.toLowerCase();
      if (
        row.assetId !== intent.assetId ||
        row.type !== 'TRADE' ||
        row.side !== 'SELL' ||
        !hashes.has(hash) ||
        row.isCombo
      )
        continue;
      matched.add(hash);
      shares += Number(row.shares);
      collateral += Number(row.amount);
    }
  }
  return matched.size === hashes.size &&
    Math.abs(shares - fill.shares) <= 1e-6 &&
    Number.isFinite(collateral) &&
    collateral > 0
    ? { ...fill, collateral }
    : pending;
}

// A delayed FOK can disappear from the order lookup. A 404 alone is never a retry signal.
export async function recoverMissingSale(
  client,
  intent,
  orderId,
  expectedShares,
  api = {
    cancelOrder,
    fetchBalanceAllowance,
    listOpenOrders,
    listWalletOpenOrders,
    listAccountTrades,
    listActivity,
  },
  retired = false,
  saveRetirement = async () => {},
  resolved = false,
) {
  const pending = { status: 'pending-reconciliation', orderId, orderNotFound: true };
  const options = () => ({ signal: AbortSignal.timeout(5000) });
  if (!orderId || !Number.isFinite(intent.attemptedAt) || Date.now() - intent.attemptedAt < 120_000)
    return pending;
  const readOpenOrders =
    client.account.walletType === WalletType.DEPOSIT_WALLET
      ? api.listWalletOpenOrders
      : api.listOpenOrders;
  // An asset filter on the signer endpoint requires the market. Order IDs are globally unique.
  const orders = readOpenOrders(client, {}, options());
  for await (const { items } of orders) {
    if (items.some((order) => order.id === orderId)) return pending;
  }
  const trades = api.listAccountTrades(
    client,
    {
      assetId: intent.assetId,
      after: String(Math.floor(intent.attemptedAt / 1000) - 60),
    },
    options(),
  );
  const hashes = new Set();
  const otherTrades = new Set();
  const seen = new Set();
  let shares = 0;
  let executedAt = 0;
  for await (const { items } of trades) {
    for (const trade of items) {
      if (trade.takerOrderId !== orderId) {
        if (
          trade.takerOrderId &&
          trade.assetId === intent.assetId &&
          trade.transactionHash &&
          /^(?:TRADE_STATUS_)?CONFIRMED$/i.test(trade.status) &&
          !trade.makerOrders?.some((maker) => maker.orderId === orderId)
        )
          otherTrades.add(trade.transactionHash.toLowerCase());
        continue;
      }
      if (seen.has(trade.id)) continue;
      if (trade.assetId !== intent.assetId || trade.side !== 'SELL') return pending;
      if (!/^(?:TRADE_STATUS_)?CONFIRMED$/i.test(trade.status) || !trade.transactionHash)
        return pending;
      const size = Number(trade.size);
      const at = Date.parse(trade.matchedAt);
      if (!trade.id || !Number.isFinite(size) || size <= 0 || !Number.isFinite(at)) return pending;
      seen.add(trade.id);
      shares += size;
      executedAt = Math.max(executedAt, at);
      hashes.add(trade.transactionHash);
    }
  }
  if (shares > intent.amount + 1e-6) return pending;
  if (shares > 0 && (resolved || Math.abs(shares - intent.amount) <= 1e-6)) {
    // Full execution and its cash credit remain verifiable even after another wallet movement.
    return confirmSaleProceeds(
      client,
      intent,
      { status: 'confirmed', orderId, shares, executedAt, settlement: [...hashes] },
      api.listActivity,
    );
  }
  const balance = await api.fetchBalanceAllowance(
    client,
    { assetType: AssetType.CONDITIONAL, assetId: intent.assetId },
    options(),
  );
  const held = Number(balance.balance) / 1e6;
  if (!Number.isFinite(held) || held < 0 || !Number.isFinite(expectedShares)) return pending;
  let fill;
  if (shares > 0) {
    fill = await confirmSaleProceeds(
      client,
      intent,
      {
        status: 'confirmed',
        orderId,
        shares,
        executedAt,
        settlement: [...hashes],
      },
      api.listActivity,
    );
    if (fill.status !== 'confirmed') return pending;
  }
  let soldByOtherOrders = 0;
  if (!shares || otherTrades.size) {
    const activity = api.listActivity(
      client,
      {
        user: client.account.wallet,
        type: ['TRADE'],
        side: 'SELL',
        pageSize: 100,
        window: { start: new Date(intent.attemptedAt - 1000) },
      },
      options(),
    );
    for await (const { items } of activity) {
      for (const row of items) {
        if (row.assetId !== intent.assetId || row.side !== 'SELL') continue;
        const hash = row.transactionHash?.toLowerCase();
        if (hashes.has(hash)) continue;
        if (
          row.type !== 'TRADE' ||
          row.isCombo ||
          !otherTrades.has(hash) ||
          !(Number(row.amount) > 0) ||
          !(Number(row.shares) > 0)
        )
          return pending;
        soldByOtherOrders += Number(row.shares);
      }
    }
  }
  // Small unsellable residuals can be absent from the CLOB balance after an external cashout.
  // Only the original order's own fills are credited here; the wallet reconciler books the rest.
  const rounding = soldByOtherOrders > 0 && held < 0.01 ? 0.01 : 0.0001;
  if (Math.abs(held + shares + soldByOtherOrders - expectedShares) > rounding) return pending;
  if (!retired && !resolved) {
    const cancellation = await api.cancelOrder(client, { orderId });
    const reason = cancellation.notCanceled?.[orderId] ?? '';
    const canceled =
      cancellation.canceled?.includes(orderId) ||
      /^(?:order (?:is |was )?)?already cancel(?:led|ed)[.!]?$/i.test(reason);
    // The exchange can also report an exhaustive set of terminal states. Check the wallet again before accounting.
    const terminalAlternatives =
      /^(?:order (?:not found|can(?:not|'t) be found)\s*[-:.]\s*)?(?:order (?:is |was )?)?(?:already )?cancell?ed or (?:already )?(?:filled|matched)[.!]?$/i.test(
        reason,
      ) ||
      /^order (?:not found|can(?:not|'t) be found)\s*[-:.]\s*(?:either )?it (?:never existed|does not exist), (?:was )?cancell?ed[,]? or (?:was )?(?:filled|matched)[.!]?$/i.test(
        reason,
      );
    if (!canceled && !terminalAlternatives) return pending;
    // Persist the exchange acknowledgment before verifying post-cancellation fills on a later tick.
    await saveRetirement();
    return pending;
  }
  return fill ?? { status: 'rejected', code: 'ORDEM_CANCELADA_SEM_EXECUCAO', orderId };
}

async function readOrderFill(client, intent, attempt) {
  if (attempt.status !== 'responded') return { status: 'pending-reconciliation' };
  const { response } = attempt;
  if (!response.ok) return { status: 'rejected', code: response.code };
  if (response.status !== 'matched') {
    return reconcileDelayedFill(client, intent, response.orderId, response.status === 'delayed');
  }

  const making = Number(response.makingAmount);
  const taking = Number(response.takingAmount);
  if (!Number.isFinite(making) || making <= 0 || !Number.isFinite(taking) || taking <= 0) {
    return { status: 'pending-reconciliation', orderId: response.orderId };
  }
  const settlement = await confirmMarketOrderFill(client, response).catch(() => []);
  if (!settlement.length) return { status: 'pending-reconciliation', orderId: response.orderId };
  let executedAt;
  for (const id of response.tradeIds) {
    const page = await listAccountTrades(
      client,
      { id },
      {
        signal: AbortSignal.timeout(5000),
      },
    )
      .firstPage()
      .catch(() => null);
    const trade = page?.items.find(
      (item) => item.id === id && item.takerOrderId === response.orderId,
    );
    if (!trade || !/^(?:TRADE_STATUS_)?CONFIRMED$/i.test(trade.status)) {
      return { status: 'pending-reconciliation', orderId: response.orderId };
    }
    const matchedAt = Date.parse(trade.matchedAt);
    if (Number.isFinite(matchedAt)) executedAt = Math.max(executedAt ?? 0, matchedAt);
  }

  return {
    status: 'confirmed',
    executedAt,
    orderId: response.orderId,
    shares: intent.side === 'buy' ? taking : making,
    collateral: intent.side === 'buy' ? making : taking,
    settlement,
  };
}

// Require wallet evidence for every execution of an expired buy or an unlinked
// target sale. A position or a similar amount on the same asset is not proof.
async function readWalletSettlement(client, intent, fills, readActivity, signal) {
  const wallet = client.account.wallet.toLowerCase();
  const sale = intent.side === 'sell';
  const side = sale ? 'SELL' : 'BUY';
  const expected = new Map();
  let start = Infinity;
  let end = 0;
  for (const { hash, shares, price, at } of fills.values()) {
    const totals = expected.get(hash) ?? { shares: 0, principal: 0 };
    totals.shares += shares;
    totals.principal += shares * price;
    expected.set(hash, totals);
    start = Math.min(start, at);
    end = Math.max(end, at);
  }
  if (Date.now() - end < 120_000) return false;
  const pages = readActivity(
    client,
    {
      user: wallet,
      type: ['TRADE'],
      side,
      pageSize: 100,
      window: { start: new Date(start - 60_000), end: new Date(end + 120_000) },
    },
    { signal },
  );
  const receipts = new Map();
  for await (const { items, limitReached } of pages) {
    if (limitReached) return false;
    for (const row of items) {
      const hash = row.transactionHash?.toLowerCase();
      const totals = expected.get(hash);
      if (!totals || row.assetId !== intent.assetId) continue;
      const amount = Number(row.amount);
      const shares = Number(row.shares);
      const prior = receipts.get(hash);
      // Fees increase the debit for a buy and reduce the credit for a sale.
      const paidMicros = Math.round(amount * 1e6);
      const inconsistent = (gross) =>
        sale ? paidMicros > Math.round(gross * 1e6) : paidMicros < Math.round(gross * 1e6);
      if (
        row.type !== 'TRADE' ||
        row.side !== side ||
        row.isCombo ||
        row.wallet?.toLowerCase() !== wallet ||
        !Number.isFinite(amount) ||
        amount <= 0 ||
        !Number.isSafeInteger(paidMicros) ||
        inconsistent(totals.principal) ||
        amount > totals.shares + 1e-6 ||
        (row.price != null &&
          (!(Number(row.price) > 0 && Number(row.price) <= 1) ||
            inconsistent(shares * Number(row.price)))) ||
        !Number.isFinite(shares) ||
        shares <= 0 ||
        Math.abs(shares - totals.shares) > 1e-6 ||
        (prior &&
          (prior.amount !== row.amount || prior.shares !== row.shares || prior.price !== row.price))
      )
        return false;
      receipts.set(hash, row);
    }
  }
  if (receipts.size !== expected.size) return false;
  return [...receipts.values()].reduce((sum, row) => sum + Number(row.amount), 0);
}

// A matched FOK may have no associated trade IDs, or the lookup may have expired.
async function readUnlinkedFill(client, intent, order, orderId, api, signal) {
  const pending = { status: 'pending-reconciliation', orderId };
  const sale = intent.side === 'sell';
  const side = sale ? 'SELL' : 'BUY';
  if (
    !orderId ||
    !intent.assetId ||
    (order && (order.id !== orderId || order.assetId !== intent.assetId || order.side !== side)) ||
    (!sale && (intent.side !== 'buy' || intent.entry?.token !== intent.assetId))
  )
    return pending;
  if (sale) {
    // Only an already matched target sale with at most unsellable dust left.
    // This lookup never cancels, retries, or turns a partial fill into a full exit.
    const remainder = intent.amount - Number(order?.sizeMatched);
    if (
      intent.closeReason !== 'auto-sell-999' ||
      !intent.entry?.id ||
      !Number.isFinite(intent.attemptedAt) ||
      Date.now() - intent.attemptedAt < 120_000 ||
      !Number.isFinite(intent.amount) ||
      !Number.isFinite(remainder) ||
      remainder < -1e-6 ||
      remainder >= 0.01 - 1e-9
    )
      return pending;
  }
  const start = intent.attemptedAt ?? intent.entry.at;
  const pages = api.listAccountTrades(
    client,
    {
      assetId: intent.assetId,
      ...(Number.isFinite(start) && { after: String(Math.floor(start / 1000) - 60) }),
    },
    { signal },
  );
  const fills = new Map();
  const otherOrders = new Set();
  for await (const { items, limitReached } of pages) {
    if (limitReached) return pending;
    for (const trade of items) {
      if (trade.takerOrderId !== orderId) {
        // A wallet receipt is keyed by asset and transaction, not by order.
        if (
          (!order || sale) &&
          trade.assetId === intent.assetId &&
          trade.side === side &&
          trade.transactionHash
        )
          otherOrders.add(trade.transactionHash.toLowerCase());
        continue;
      }
      const shares = Number(trade.size);
      const price = Number(trade.price);
      const at = Date.parse(trade.matchedAt);
      if (
        !trade.id ||
        trade.assetId !== intent.assetId ||
        trade.side !== side ||
        trade.traderSide !== 'TAKER' ||
        !/^(?:TRADE_STATUS_)?CONFIRMED$/i.test(trade.status) ||
        !/^0x[\da-f]{64}$/i.test(trade.transactionHash) ||
        !Number.isFinite(at) ||
        !Number.isFinite(shares) ||
        shares <= 0 ||
        !(price > 0 && price < 1)
      )
        return pending;
      const hash = trade.transactionHash.toLowerCase();
      const prior = fills.get(trade.id);
      if (
        prior &&
        (prior.shares !== shares || prior.price !== price || prior.hash !== hash || prior.at !== at)
      )
        return pending;
      fills.set(trade.id, { shares, price, at, hash });
    }
  }
  let shares = 0;
  let collateral = 0;
  let executedAt = 0;
  const settlement = new Set();
  for (const fill of fills.values()) {
    if (otherOrders.has(fill.hash)) return pending;
    shares += fill.shares;
    collateral += fill.shares * fill.price;
    executedAt = Math.max(executedAt, fill.at);
    settlement.add(fill.hash);
  }
  if (
    !fills.size ||
    (order && Math.abs(shares - Number(order.sizeMatched)) > 1e-6) ||
    // The executor subtracts the actual fills, even if the order size was rounded.
    (sale && (shares - intent.amount > 1e-6 || intent.amount - shares >= 0.01 - 1e-9)) ||
    !Number.isFinite(collateral) ||
    collateral <= 0
  )
    return pending;
  if (!order || sale) {
    const paid = await readWalletSettlement(client, intent, fills, api.listActivity, signal);
    if (!Number.isFinite(paid) || paid <= 0) return pending;
    // Buys keep principal and fees separate. Sales use the net wallet credit.
    if (sale) {
      // Clamp only a rounding excess, never increase a partial sale.
      shares = Math.min(shares, intent.amount);
      collateral = paid;
    }
  }
  return {
    status: 'confirmed',
    orderId,
    shares,
    collateral,
    executedAt,
    ...(sale && { creditVerified: true }),
    settlement: [...settlement],
  };
}

export async function reconcileDelayedFill(
  client,
  intent,
  orderId,
  delayed,
  api = { fetchOrder, listAccountTrades, listActivity },
) {
  const pending = { status: 'pending-reconciliation', orderId };
  const options = () => ({ signal: AbortSignal.timeout(5000) });
  let order;
  try {
    order = await api.fetchOrder(client, { orderId }, options());
  } catch (error) {
    if (delayed && error?.status === 404) {
      if (intent.side === 'buy') {
        const recovered = await readUnlinkedFill(
          client,
          intent,
          null,
          orderId,
          api,
          options().signal,
        ).catch(() => pending);
        if (recovered.status === 'confirmed') return recovered;
      }
      return { ...pending, orderNotFound: true };
    }
    return pending;
  }
  if (!order) return pending;

  const shares = Number(order.sizeMatched);
  const canceled = /^(?:ORDER_STATUS_)?CANCEL(?:LED|ED)$/i.test(order.status);
  if (canceled && shares === 0) return { status: 'rejected', code: 'ORDEM_CANCELADA_SEM_EXECUCAO' };
  if (!canceled && !/^(?:ORDER_STATUS_)?MATCHED$/i.test(order.status)) return pending;
  if (!Number.isFinite(shares) || shares <= 0) return pending;
  if (!order.associateTrades?.length) {
    if (!delayed || canceled) return pending;
    return readUnlinkedFill(client, intent, order, orderId, api, options().signal).catch(
      () => pending,
    );
  }

  const settlement = new Set();
  let filled = 0;
  let collateral = 0;
  let executedAt;
  for (const id of new Set(order.associateTrades)) {
    const page = await api
      .listAccountTrades(client, { id }, options())
      .firstPage()
      .catch(() => null);
    const trade = page?.items.find((item) => item.id === id && item.takerOrderId === orderId);
    if (!trade || !/^(?:TRADE_STATUS_)?CONFIRMED$/i.test(trade.status)) return pending;

    const size = Number(trade.size);
    const price = Number(trade.price);
    if (!Number.isFinite(size) || size <= 0 || !Number.isFinite(price) || price <= 0 || price >= 1)
      return pending;

    if (trade.transactionHash) settlement.add(trade.transactionHash);
    filled += size;
    collateral += size * price;
    const matchedAt = Date.parse(trade.matchedAt);
    if (Number.isFinite(matchedAt)) executedAt = Math.max(executedAt ?? 0, matchedAt);
  }

  if (Math.abs(filled - shares) > 1e-6) return pending;
  return {
    status: 'confirmed',
    orderId,
    shares,
    collateral,
    executedAt,
    ...(settlement.size ? { settlement: [...settlement] } : {}),
  };
}
