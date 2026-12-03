import { LEADERBOARD_CATEGORIES } from '@stakeframe/shared';

export const favoriteTradeIntervalMs = 3_000;
export const rankingRefreshMs = 6 * 60 * 60_000;
export const recommendationRefreshMs = 60 * 60_000;

export function recommendationWindows() {
  return LEADERBOARD_CATEGORIES.map(
    (category) =>
      ({
        category,
        timePeriod: 'MONTH',
        orderBy: 'PNL',
      }) as const,
  );
}

export function remainingDelay(now: number, started: number, interval: number, resumeAt = 0) {
  return Math.max(0, started + interval - now, resumeAt - now);
}

export function tradeRetryDelay(header: string | null, now: number) {
  const retry = header?.trim();
  const delay =
    retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : retry ? Date.parse(retry) - now : NaN;
  return Number.isFinite(delay) ? Math.max(5_000, delay) : 10_000;
}
