import { betPageSchema, type RealPosition } from '@stakeframe/shared';
import { request } from './api.js';

export async function overviewOpenBets(signal: AbortSignal) {
  const load = (page: number) =>
    request(`/api/v1/bets?page=${page}&pageSize=100&state=open`, betPageSchema, { signal });
  const first = await load(1);
  const items = [...first.items];
  for (let page = 2; (page - 1) * 100 < first.total; page++) {
    const next = await load(page);
    items.push(...next.items);
    if (next.items.length < 100) break;
  }
  return items.filter((bet) => bet.state === 'open');
}

export function openPolymarketExposure(positions: RealPosition[]) {
  let count = 0,
    cost = 0,
    potentialProfit = 0;
  for (const position of positions) {
    if (position.pnl !== undefined || position.reason || position.shares <= 0) continue;
    const remaining = Math.max(0, position.shares - (position.exit?.filled ?? 0));
    if (remaining === 0) continue;
    const remainingCost =
      (position.stake + (position.entryFees ?? 0)) * (remaining / position.shares);
    count++;
    cost += remainingCost;
    potentialProfit += remaining - remainingCost;
  }
  return { count, cost, potentialProfit };
}
