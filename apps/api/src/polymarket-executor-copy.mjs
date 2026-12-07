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
  if (attempt.status !== 'responded') return { status: 'pending-reconciliation' };
  const { response } = attempt;
  if (!response.ok) return { status: 'rejected', code: response.code };
  if (response.status !== 'matched') {
    return { status: 'pending-reconciliation', orderId: response.orderId };
  }

  const making = Number(response.makingAmount);
  const taking = Number(response.takingAmount);
  if (!Number.isFinite(making) || making <= 0 || !Number.isFinite(taking) || taking <= 0) {
    return { status: 'pending-reconciliation', orderId: response.orderId };
  }
  const settlement = await confirmMarketOrderFill(client, response);
  if (!settlement.length) return { status: 'pending-reconciliation', orderId: response.orderId };
  return {
    status: 'confirmed',
    orderId: response.orderId,
    shares: intent.side === 'buy' ? taking : making,
    collateral: intent.side === 'buy' ? making : taking,
    settlement,
  };
}
