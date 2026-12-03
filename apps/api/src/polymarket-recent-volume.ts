import { z } from 'zod';
import { polymarketRecentVolumeSchema } from '@stakeframe/shared';

const tradePage = z.object({
  data: z
    .array(
      z.object({
        proxy_wallet: z.string(),
        timestamp: z.number().int(),
        price: z.number().finite().min(0).max(1),
        size: z.number().finite().nonnegative(),
      }),
    )
    .max(250)
    .nullable(),
  pagination: z.object({ next_cursor: z.string().min(1).max(4096).nullable() }),
});

export async function fetchRecentVolume(wallet: string, fetchImpl = fetch, now = Date.now()) {
  const end = Math.floor(now / 1000);
  const start = end - 14 * 86_400;
  const url = new URL('https://data-api.polymarket.com/v2/trades');
  url.search = new URLSearchParams({
    user: wallet,
    start: String(start),
    end: String(end),
    limit: '250',
    taker_only: 'false',
  }).toString();
  const visited = new Set<string>();
  const signal = AbortSignal.timeout(12_000);
  let volume = 0;
  for (let page = 0; page < 8; page += 1) {
    const response = await fetchImpl(url, { redirect: 'error', signal });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('POLYMARKET_RECENT_VOLUME_UNAVAILABLE');
    }
    const { data, pagination } = tradePage.parse(await response.json());
    for (const trade of data ?? []) {
      if (trade.proxy_wallet.toLowerCase() !== wallet.toLowerCase()) {
        throw new Error('POLYMARKET_RECENT_VOLUME_WALLET_MISMATCH');
      }
      if (trade.timestamp >= start && trade.timestamp <= end) volume += trade.price * trade.size;
    }
    const cursor = pagination.next_cursor;
    if (!cursor) return polymarketRecentVolumeSchema.parse({ volume, complete: true });
    if (visited.has(cursor)) break;
    visited.add(cursor);
    url.searchParams.set('cursor', cursor);
  }
  return polymarketRecentVolumeSchema.parse({ volume, complete: false });
}

type RecentVolume = Awaited<ReturnType<typeof fetchRecentVolume>>;
const cache = new Map<string, { value: RecentVolume; expires: number }>();
const inFlight = new Map<string, Promise<RecentVolume>>();
const queue: (() => void)[] = [];
let active = 0;

export async function readRecentVolume(wallet: string): Promise<RecentVolume> {
  const key = wallet.toLowerCase();
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) return cached.value;
  const existing = inFlight.get(key);
  if (existing) return existing;
  if (queue.length >= 32) throw new Error('POLYMARKET_RECENT_VOLUME_QUEUE_FULL');

  const task = new Promise<RecentVolume>((resolve, reject) => {
    const run = () => {
      active += 1;
      void fetchRecentVolume(key)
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
