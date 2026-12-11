import {
  betPageSchema,
  positionBalance,
  positionRealizations,
  saoPauloDate,
  type RealPosition,
} from '@stakeframe/shared';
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
    residual = 0,
    cost = 0,
    potentialProfit = 0;
  for (const position of positions) {
    if (position.pnl !== undefined || position.reason || position.shares <= 0) continue;
    const { remaining, cost: remainingCost, residual: isResidual } = positionBalance(position);
    if (remaining === 0) continue;
    if (isResidual) residual++;
    count++;
    cost += remainingCost;
    potentialProfit += remaining - remainingCost;
  }
  return { count, residual, cost, potentialProfit };
}

export function settledPolymarket(positions: RealPosition[], from: string, to = from) {
  let count = 0,
    profit = 0;
  for (const position of positions) {
    if (position.reason) continue;
    if (position.pnl !== undefined && position.settledAt !== undefined) {
      const date = saoPauloDate(new Date(position.settledAt));
      if (date >= from && date <= to) count++;
    }
    for (const event of positionRealizations(position)) {
      if (event.at === undefined) continue;
      const date = saoPauloDate(new Date(event.at));
      if (date >= from && date <= to) profit += event.pnl;
    }
  }
  return { count, profit };
}
