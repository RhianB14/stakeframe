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
): Promise<PolymarketProfile> {
  if (status === 'OPEN') return readPolymarketProfile(wallet, status, cursor);

  const key = JSON.stringify([wallet.toLowerCase(), cursor]);
  const cached = closedPages.get(key);
  closedPages.delete(key);
  if (cached && cached.expiresAt > Date.now()) {
    closedPages.set(key, cached);
    return cached.page;
  }
  const pending = pendingClosedPages.get(key);
  if (pending) return pending;

  const request = readPolymarketProfile(wallet, status, cursor);
  pendingClosedPages.set(key, request);
  try {
    const page = await request;
    if (closedPages.size >= closedPageCacheLimit) {
      const oldest = closedPages.keys().next();
      if (!oldest.done) closedPages.delete(oldest.value);
    }
    closedPages.set(key, { page, expiresAt: Date.now() + closedPageTtlMs });
    return page;
  } finally {
    pendingClosedPages.delete(key);
  }
}
