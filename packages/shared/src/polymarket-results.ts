import { saoPauloDate } from './decimal.js';
import {
  positionCost,
  positionEntryTime,
  type RealBankroll,
  type RealPosition,
} from './polymarket-trades.js';

export function positionEventDate(row: Pick<RealPosition, 'timing' | 'eventDate'>) {
  return row.timing ? saoPauloDate(new Date(row.timing.startsAt)) : (row.eventDate ?? null);
}

// Proceeds are net wallet credits. Sale fees are disclosed, never subtracted again.
function salesOf(row: RealPosition) {
  const sales = [...(row.sales ?? [])];
  const target = row.targetSale;
  if (target && !sales.some((sale) => sale.orderId === target.orderId))
    sales.push({ ...target, target: true });
  return [...sales, ...(row.manualSales ?? [])].sort((a, b) => a.at - b.at);
}

export type Realization = { at: number | undefined; cost: number; pnl: number };

// Keep the actual time of each confirmed disposal. On settlement only book the
// difference from lifetime P&L so a later redemption cannot count a sale twice.
export function positionRealizations(row: RealPosition): Realization[] {
  if (row.reason) return [];
  const cost = positionCost(row);
  const result: Realization[] = [];
  let booked = 0;
  let allocated = 0;
  const exit = row.exit;
  if (exit && exit.filled > 0 && row.shares > 0) {
    const sales = salesOf(row);
    const filled = sales.reduce((n, s) => n + (s.shares ?? 0), 0);
    const received = sales.reduce((n, s) => n + (s.received ?? 0), 0);
    const complete =
      sales.length > 0 &&
      sales.every((s) => s.shares != null && s.received != null) &&
      Math.abs(filled - exit.filled) <= 1.000001e-6 &&
      Math.abs(received - exit.proceeds) <= 1.000001e-6;
    if (complete) {
      for (const sale of sales) {
        const part = Math.min(cost - allocated, cost * (sale.shares! / row.shares));
        const pnl = sale.received! - part;
        result.push({ at: sale.at, cost: part, pnl });
        booked += pnl;
        allocated += part;
      }
    } else if (row.pnl === undefined) {
      // Older snapshots sometimes only retained a cumulative exit. Never invent its day.
      const part = cost * Math.min(1, exit.filled / row.shares);
      result.push({ at: undefined, cost: part, pnl: exit.proceeds - part });
    }
  }
  if (row.pnl !== undefined) {
    const part = { at: row.settledAt, cost: cost - allocated, pnl: row.pnl - booked };
    if (!result.length || part.cost > 1e-8 || Math.abs(part.pnl) > 1e-8) result.push(part);
  }
  return result;
}

export function positionRealized(row: RealPosition) {
  if (row.reason) return undefined;
  if (row.pnl !== undefined) return row.pnl;
  if (!row.exit?.filled || !(row.shares > 0)) return undefined;
  return row.exit.proceeds - positionCost(row) * Math.min(1, row.exit.filled / row.shares);
}

export function tradingFees(rows: RealPosition[], inPeriod: (at: number) => boolean = () => true) {
  let buys = 0,
    sales = 0,
    pending = 0,
    known = 0;
  for (const row of rows) {
    if (row.reason) continue;
    if (inPeriod(positionEntryTime(row))) {
      if (row.entryFees == null) pending++;
      else {
        buys += row.entryFees;
        known++;
      }
    }
    const exits = salesOf(row);
    if (row.exit?.filled && !exits.length) pending++;
    for (const sale of exits) {
      if (!inPeriod(sale.at)) continue;
      if (sale.fee == null) pending++;
      else {
        sales += sale.fee;
        known++;
      }
    }
  }
  return { buys, sales, pending, total: pending && !known ? null : buys + sales };
}

export function portfolioResult(
  bankroll: RealBankroll | undefined,
  portfolio: number | null | undefined,
) {
  if (bankroll?.initial == null || portfolio == null || bankroll.sync?.issue) return null;
  const invested = bankroll.movements.reduce(
    (n, m) => n + (m.kind === 'deposit' ? m.amount : -m.amount),
    bankroll.initial,
  );
  return portfolio - invested;
}
