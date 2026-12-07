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
    const order = await fetchOrder(
      client,
      { orderId: response.orderId },
      {
        signal: AbortSignal.timeout(5000),
      },
    ).catch(() => null);
    if (order && /^cancel(?:led|ed)$/i.test(order.status) && Number(order.sizeMatched) === 0) {
      return { status: 'rejected', code: 'ORDEM_CANCELADA_SEM_EXECUCAO' };
    }
    return { status: 'pending-reconciliation', orderId: response.orderId };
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
    if (!trade || !/^confirmed$/i.test(trade.status)) {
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
