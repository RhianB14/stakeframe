import { createPublicClient } from '@polymarket/client';
import { fetchUserPnl, UserPnlFidelity, UserPnlInterval } from '@polymarket/client/actions';
import {
  polymarketProfitSchema,
  type PolymarketProfit,
  type PolymarketProfitPeriod,
} from '@stakeframe/shared';

const grids = {
  '1d': { interval: UserPnlInterval.OneDay, hours: 24, step: 1, fidelity: UserPnlFidelity.OneHour },
  '1w': {
    interval: UserPnlInterval.OneWeek,
    hours: 168,
    step: 3,
    fidelity: UserPnlFidelity.ThreeHours,
  },
  '1m': {
    interval: UserPnlInterval.OneMonth,
    hours: 720,
    step: 12,
    fidelity: UserPnlFidelity.TwelveHours,
  },
  max: { interval: UserPnlInterval.Max, hours: 0, step: 24, fidelity: UserPnlFidelity.OneDay },
};

type Point = {
  timestamp: number;
  tradePnl: string | null;
  economicPnl: string | null;
  feesPaid: string | null;
};

function amount(value: string | null) {
  if (value == null || !value.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

// /v2/user-pnl reports cumulative amounts. A wallet created inside the window
// has no opening observation. Subtracting its first trade would erase that P/L.
export function profitForWindow(
  wallet: string,
  period: PolymarketProfitPeriod,
  points: readonly Point[],
): PolymarketProfit {
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last || points.some((p, i) => i > 0 && p.timestamp <= points[i - 1]!.timestamp))
    throw new Error('POLYMARKET_PROFIT_MISSING');
  const { hours, step } = grids[period];
  const fullWindow =
    period !== 'max' && last.timestamp - first.timestamp >= (hours - step) * 3_600_000;
  const change = (field: 'tradePnl' | 'economicPnl' | 'feesPaid') => {
    const closing = amount(last[field]);
    const opening = fullWindow ? amount(first[field]) : 0;
    return closing === null || opening === null ? null : closing - opening;
  };
  return polymarketProfitSchema.parse({
    wallet,
    period,
    asOf: last.timestamp,
    tradePnl: change('tradePnl'),
    economicPnl: change('economicPnl'),
    feesPaid: change('feesPaid'),
  });
}

const client = createPublicClient();
async function loadProfit(wallet: string, period: PolymarketProfitPeriod) {
  const series = await fetchUserPnl(
    client,
    {
      user: wallet,
      interval: grids[period].interval,
      fidelity: grids[period].fidelity,
    },
    { signal: AbortSignal.timeout(6000) },
  );
  if (
    series.wallet.toLowerCase() !== wallet ||
    series.interval !== period ||
    series.fidelity !== grids[period].fidelity
  )
    throw new Error('POLYMARKET_PROFIT_MISMATCH');
  return profitForWindow(wallet, period, series.points);
}

// Keep requests off the trading loop. Only concurrent reads for the exact
// same wallet and window can share a response. Failed reads are never cached.
export function createProfitReader(load = loadProfit) {
  const cache = new Map<string, { until: number; task: Promise<PolymarketProfit> }>();
  return (wallet: string, period: PolymarketProfitPeriod) => {
    const key = wallet + ':' + period;
    const cached = cache.get(key);
    if (cached && cached.until > Date.now()) return cached.task;
    if (cache.size >= 256) cache.delete(cache.keys().next().value!);
    const task = load(wallet, period).catch((error: unknown) => {
      if (cache.get(key)?.task === task) cache.delete(key);
      throw error;
    });
    cache.set(key, { task, until: Date.now() + 25_000 });
    return task;
  };
}
