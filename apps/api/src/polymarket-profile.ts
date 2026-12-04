import { readPolymarketProfile } from '@stakeframe/db';
import { type PolymarketProfile, type polymarketPositionTabs } from '@stakeframe/shared';

export { readPolymarketProfile };

const closedPageTtlMs = 5 * 60_000;
const closedPageCacheLimit = 1_000;
const closedPages = new Map<string, { page: PolymarketProfile; expiresAt: number }>();
const pendingClosedPages = new Map<string, Promise<PolymarketProfile>>();

export async function readCachedPolymarketProfile(
  wallet: string,
  status: (typeof polymarketPositionTabs)[number],
  cursor: string | undefined,
  start?: number,
): Promise<PolymarketProfile> {
  const key = JSON.stringify([wallet.toLowerCase(), status, cursor, start]);
  const cached = closedPages.get(key);
  closedPages.delete(key);
  if (cached && cached.expiresAt > Date.now()) {
    closedPages.set(key, cached);
    return cached.page;
  }
  const pending = pendingClosedPages.get(key);
  if (pending) return pending;

  const request = readPolymarketProfile(wallet, status, cursor, undefined, start);
  pendingClosedPages.set(key, request);
  try {
    const page = await request;
    if (closedPages.size >= closedPageCacheLimit) {
      const oldest = closedPages.keys().next();
      if (!oldest.done) closedPages.delete(oldest.value);
    }
    closedPages.set(key, {
      page,
      expiresAt: Date.now() + (status === 'OPEN' ? 30_000 : closedPageTtlMs),
    });
    return page;
  } finally {
    pendingClosedPages.delete(key);
  }
}
