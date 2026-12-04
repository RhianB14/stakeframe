import { z } from 'zod';
import { fetchPolymarketRead } from '@stakeframe/db';
import { polymarketRecentVolumeSchema } from '@stakeframe/shared';

const userVolume = z.object({
  data: z.object({ volume_usdc: z.number().finite().nonnegative() }),
});

export async function fetchRecentVolume(
  wallet: string,
  fetchImpl = fetch,
  now = Date.now(),
  days = 14,
) {
  const end = Math.floor(now / 1000);
  const start = (Math.floor(end / 86_400) - days + 1) * 86_400;
  const url = new URL('https://data-api.polymarket.com/v2/user-volume');
  url.search = new URLSearchParams({
    user: wallet,
    start: String(start),
    end: String(end),
  }).toString();
  const response = await fetchPolymarketRead(url, fetchImpl);
  const { data } = userVolume.parse(await response.json());
  return polymarketRecentVolumeSchema.parse({ volume: data.volume_usdc, complete: true });
}

type RecentVolume = Awaited<ReturnType<typeof fetchRecentVolume>>;
const cache = new Map<string, { value: RecentVolume; expires: number }>();
const inFlight = new Map<string, Promise<RecentVolume>>();
const queue: (() => void)[] = [];
let active = 0;

export async function readRecentVolume(wallet: string, days = 14): Promise<RecentVolume> {
  const normalized = wallet.toLowerCase();
  const key = `${normalized}:${days}:${Math.floor(Date.now() / 86_400_000)}`;
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) return cached.value;
  const existing = inFlight.get(key);
  if (existing) return existing;
  if (queue.length >= 32) throw new Error('POLYMARKET_RECENT_VOLUME_QUEUE_FULL');

  const task = new Promise<RecentVolume>((resolve, reject) => {
    const run = () => {
      active += 1;
      void fetchRecentVolume(normalized, undefined, Date.now(), days)
        .then((value) => {
          if (cache.size >= 512) {
            const oldest = cache.keys().next();
            if (!oldest.done) cache.delete(oldest.value);
          }
          cache.set(key, { value, expires: Date.now() + 5 * 60_000 });
          resolve(value);
        }, reject)
        .finally(() => {
          active -= 1;
          queue.shift()?.();
        });
    };
    if (active < 4) run();
    else queue.push(run);
  });
  inFlight.set(key, task);
  try {
    return await task;
  } finally {
    inFlight.delete(key);
  }
}
