import {
  PolymarketReadDeferred,
  readPolymarketProfile,
  type PolymarketRankingStore,
} from '@stakeframe/db';
import type { PolymarketProfile } from '@stakeframe/shared';
import { tradeRetryDelay } from './polymarket-cadence.js';

type Store = Pick<
  PolymarketRankingStore,
  'positionSnapshotCandidates' | 'saveClosedPositionSnapshot'
>;
const minute = 60_000;

// This budget belongs only to the background profile cache. A throttled
// history request must never suspend live trades or change their cursors.
export function snapshotRefresh(
  store: Store,
  signal: AbortSignal,
  defer: () => boolean,
  request: typeof fetch = fetch,
) {
  let resume = 0;
  const retries = new Map<string, { until: number; wait: number }>();
  const read: typeof fetch = async (url, init) => {
    const response = await request(url, {
      ...init,
      signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
    });
    if (response.status === 429 || response.status === 503) {
      const now = Date.now();
      resume = now + tradeRetryDelay(response.headers.get('Retry-After'), now);
      await response.body?.cancel();
      throw new PolymarketReadDeferred(resume);
    }
    return response;
  };
  return async (favorites: string[]) => {
    const now = Date.now();
    if (signal.aborted || now < resume || defer()) return;
    const cooling: string[] = [];
    for (const [wallet, retry] of retries) {
      if (retry.until > now) cooling.push(wallet);
      else if (now - retry.until > 60 * minute) retries.delete(wallet);
    }
    for (const wallet of await store.positionSnapshotCandidates(favorites, 2, cooling)) {
      if (signal.aborted || defer()) return;
      const pages: { cursor: string | null; data: PolymarketProfile }[] = [];
      const visited = new Set<string>();
      let cursor: string | null = null;
      let phase = 'read';
      try {
        do {
          if (cursor && visited.has(cursor)) throw new Error('POLYMARKET_POSITION_CURSOR_LOOP');
          if (cursor) visited.add(cursor);
          const data = await readPolymarketProfile(wallet, 'CLOSED', cursor ?? undefined, read);
          if (signal.aborted) return;
          pages.push({ cursor, data });
          cursor = data.nextCursor;
        } while (cursor && pages.length < 16);
        phase = 'save';
        await store.saveClosedPositionSnapshot(wallet, pages, cursor === null);
        retries.delete(wallet);
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof PolymarketReadDeferred) {
          console.warn('POLYMARKET_POSITION_SNAPSHOT_DEFERRED');
          return;
        }
        const wait = Math.min(30 * minute, 2 * (retries.get(wallet)?.wait ?? 150000));
        retries.set(wallet, { wait, until: Date.now() + wait });
        // Log only a stable class and progress. Never log addresses or payloads.
        const reason =
          error instanceof Error &&
          /^POLYMARKET_(UPSTREAM_\d{3}|POSITION_(WALLET_MISMATCH|CURSOR_LOOP))$/.test(error.message)
            ? error.message
            : error instanceof Error && error.name === 'ZodError'
              ? 'schema'
              : phase;
        console.warn('POLYMARKET_POSITION_SNAPSHOT_FAILED', reason, pages.length, wait / minute);
      }
    }
  };
}
