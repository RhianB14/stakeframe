import { describe, expect, it, vi } from 'vitest';
import {
  fetchRecentVolume,
  readRecentVolume,
} from '../../apps/api/src/polymarket-recent-volume.js';
import {
  favoriteTradeIntervalMs,
  rankingRefreshMs,
  recommendationRefreshMs,
  recommendationWindows,
  remainingDelay,
  tradeRetryDelay,
} from '../../apps/worker/src/polymarket-cadence.js';

describe('Polymarket collection cadence', () => {
  it('targets three seconds without overlapping slow cycles or bypassing backoff', () => {
    expect(remainingDelay(1_200, 1_000, favoriteTradeIntervalMs)).toBe(2_800);
    expect(remainingDelay(4_500, 1_000, favoriteTradeIntervalMs)).toBe(0);
    expect(remainingDelay(1_200, 1_000, favoriteTradeIntervalMs, 8_000)).toBe(6_800);
    expect(tradeRetryDelay('12', 0)).toBe(12_000);
    expect(tradeRetryDelay('Thu, 01 Jan 1970 00:00:20 GMT', 1_000)).toBe(19_000);
    expect(tradeRetryDelay(null, 0)).toBe(10_000);
  });

  it('refreshes just the three monthly profit series between full ranking cycles', () => {
    expect(recommendationRefreshMs).toBe(3_600_000);
    expect(rankingRefreshMs).toBe(6 * recommendationRefreshMs);
    expect(recommendationWindows().map(({ category }) => category)).toEqual([
      'OVERALL',
      'SPORTS',
      'ESPORTS',
    ]);
    expect(
      recommendationWindows().every(
        ({ timePeriod, orderBy }) => timePeriod === 'MONTH' && orderBy === 'PNL',
      ),
    ).toBe(true);
  });

  it('fetches aggregate volume for exactly fourteen UTC dates', async () => {
    const wallet = '0x' + 'a'.repeat(40);
    const now = 1_796_200_000_000;
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      expect(url.pathname).toBe('/v2/user-volume');
      expect(Number(url.searchParams.get('start'))).toBe(
        (Math.floor(now / 1000 / 86_400) - 13) * 86_400,
      );
      return Response.json({ data: { volume_usdc: 8 } });
    });
    expect(await fetchRecentVolume(wallet, fetcher, now)).toEqual({ volume: 8, complete: true });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('limits recommendation traffic to four concurrent requests and merges duplicate reads', async () => {
    let running = 0;
    let peak = 0;
    const fetcher = vi.fn(async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return Response.json({ data: { volume_usdc: 0 } });
    });
    vi.stubGlobal('fetch', fetcher);
    try {
      const wallets = Array.from(
        { length: 24 },
        (_, index) => '0x' + (index + 100).toString(16).padStart(40, '0'),
      );
      await Promise.all([...wallets, wallets[0]!].map((wallet) => readRecentVolume(wallet)));
      await readRecentVolume(wallets[0]!);
      expect(fetcher).toHaveBeenCalledTimes(24);
      expect(peak).toBe(4);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
