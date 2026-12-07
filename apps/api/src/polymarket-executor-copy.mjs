import { fetchOrder, listAccountTrades } from '@polymarket/client/actions';
import {
  confirmMarketOrderFill,
  executeMarketOrder,
  readMarketOrderAttempt,
} from './polymarket-executor-orders.mjs';

export async function executeCopyIntent(client, journal, intent) {
  const previous = await readMarketOrderAttempt(client, journal, intent.id).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  const attempt = previous ?? (await executeMarketOrder(client, journal, intent));
  return reconcileCopyIntent(client, intent, attempt);
}

export async function reconcileCopyIntent(client, intent, attempt) {
  if (attempt.status !== 'responded') return { status: 'pending-reconciliation' };
  const { response } = attempt;
  if (!response.ok) return { status: 'rejected', code: response.code };
  if (response.status !== 'matched') {
    return reconcileDelayedFill(client, response.orderId, response.status === 'delayed');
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

async function reconcileDelayedFill(client, orderId, delayed) {
  const pending = { status: 'pending-reconciliation', orderId };
  const options = () => ({ signal: AbortSignal.timeout(5000) });
  let order;
  try {
    order = await fetchOrder(client, { orderId }, options());
  } catch (error) {
    if (delayed && error?.status === 404) return { ...pending, orderNotFound: true };
    return pending;
  }
  if (!order) return pending;

  const shares = Number(order.sizeMatched);
  const canceled = /^(?:ORDER_STATUS_)?CANCEL(?:LED|ED)$/i.test(order.status);
  if (canceled && shares === 0) return { status: 'rejected', code: 'ORDEM_CANCELADA_SEM_EXECUCAO' };
  if (!canceled && !/^(?:ORDER_STATUS_)?MATCHED$/i.test(order.status)) return pending;
  if (!Number.isFinite(shares) || shares <= 0 || !order.associateTrades?.length) return pending;

  let filled = 0;
  let collateral = 0;
  let executedAt;
  for (const id of new Set(order.associateTrades)) {
    const page = await listAccountTrades(client, { id }, options())
      .firstPage()
      .catch(() => null);
    const trade = page?.items.find((item) => item.id === id && item.takerOrderId === orderId);
    if (!trade || !/^(?:TRADE_STATUS_)?CONFIRMED$/i.test(trade.status)) return pending;

    const size = Number(trade.size);
    const price = Number(trade.price);
    if (!Number.isFinite(size) || size <= 0 || !Number.isFinite(price) || price <= 0 || price >= 1)
      return pending;

    filled += size;
    collateral += size * price;
    const matchedAt = Date.parse(trade.matchedAt);
    if (Number.isFinite(matchedAt)) executedAt = Math.max(executedAt ?? 0, matchedAt);
  }

  if (Math.abs(filled - shares) > 1e-6) return pending;
  return { status: 'confirmed', orderId, shares, collateral, executedAt };
}
