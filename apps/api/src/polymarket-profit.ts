import { createPublicClient } from '@polymarket/client';
import {
  fetchUserPnl,
  fetchUserStats,
  UserPnlFidelity,
  UserPnlInterval,
} from '@polymarket/client/actions';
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

// /v2/user-pnl reports cumulative amounts on an aligned time grid. The
// published join date distinguishes a new wallet from an incomplete response.
export function profitForWindow(
  wallet: string,
  period: PolymarketProfitPeriod,
  points: readonly Point[],
  { now, joinedAt }: { now: number; joinedAt: number | null } = { now: Date.now(), joinedAt: null },
): PolymarketProfit {
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last || points.some((p, i) => i > 0 && p.timestamp <= points[i - 1]!.timestamp))
    throw new Error('POLYMARKET_PROFIT_MISSING');
  const { hours, step } = grids[period];
  const start = now - hours * 3_600_000;
  const gridMs = step * 3_600_000;
  const openingGrid = Math.ceil(start / gridMs) * gridMs;
  const openingPoint = points.find((point) => point.timestamp >= start);
  const createdInWindow = joinedAt !== null && joinedAt >= start && joinedAt <= last.timestamp;
  const useZero = period === 'max' || createdInWindow;
  const hasOpening =
    joinedAt !== null &&
    joinedAt < start &&
    openingPoint?.timestamp === openingGrid &&
    openingPoint.timestamp < last.timestamp;
  const change = (field: 'tradePnl' | 'economicPnl' | 'feesPaid') => {
    const closing = amount(last[field]);
    const opening = useZero ? 0 : hasOpening && openingPoint ? amount(openingPoint[field]) : null;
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
  const now = Date.now();
  const options = { signal: AbortSignal.timeout(6000) };
  const [series, stats] = await Promise.all([
    fetchUserPnl(
      client,
      {
        user: wallet,
        interval: grids[period].interval,
        fidelity: grids[period].fidelity,
      },
      options,
    ),
    period === 'max' ? null : fetchUserStats(client, { user: wallet }, options).catch(() => null),
  ]);
  if (
    series.wallet.toLowerCase() !== wallet ||
    series.interval !== period ||
    series.fidelity !== grids[period].fidelity
  )
    throw new Error('POLYMARKET_PROFIT_MISMATCH');
  const joinedAt = stats?.wallet.toLowerCase() === wallet ? stats.joinDate : null;
  return profitForWindow(wallet, period, series.points, { now, joinedAt });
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
