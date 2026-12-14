import { setTimeout as delay } from 'node:timers/promises';
import {
  polymarketSourcePositionPageSchema,
  type PolymarketProfile,
  type polymarketPositionTabs,
} from '@stakeframe/shared';

export async function readPolymarketProfile(
  wallet: string,
  status: (typeof polymarketPositionTabs)[number],
  cursor: string | undefined,
  fetchImpl: typeof fetch = fetch,
  start?: number,
): Promise<PolymarketProfile> {
  const url = new URL('https://data-api.polymarket.com/v2/positions');
  url.search = new URLSearchParams({ user: wallet, status, limit: '50' }).toString();
  if (start !== undefined) url.searchParams.set('start', String(start));
  if (cursor) {
    url.searchParams.set('cursor', cursor);
  } else {
    url.searchParams.set('sort_by', 'TIMESTAMP');
    url.searchParams.set('sort_direction', 'DESC');
  }
  const response = await fetchPolymarketRead(url, fetchImpl);
  const page = polymarketSourcePositionPageSchema.parse(await response.json());
  const rows = page.data ?? [];
  if (rows.some((row) => row.proxy_wallet.toLowerCase() !== wallet.toLowerCase())) {
    throw new Error('POLYMARKET_POSITION_WALLET_MISMATCH');
  }
  const positions: PolymarketProfile['positions'] = [];
  const resolvedPositions: PolymarketProfile['positions'] = [];
  for (const row of rows) {
    const resolved =
      status === 'OPEN' &&
      (row.redeemable ||
        row.status === 'REDEEMABLE' ||
        row.status === 'REDEEMABLE_LOST' ||
        row.status === 'CLOSED');
    const target = resolved ? resolvedPositions : positions;
    target.push({
      tokenId: row.token_id,
      title: row.title || 'Mercado sem título',
      outcome: row.outcome || '—',
      eventSlug: row.event_slug ?? '',
      activityAt: row.last_event_at ?? null,
      entryPrice: row.avg_price ?? null,
      currentPrice: status === 'OPEN' && !resolved ? (row.current_price ?? null) : null,
      entryCost:
        status === 'OPEN'
          ? (row.entry_cost_usdc ?? null)
          : row.total_size == null || row.avg_price == null
            ? null
            : row.total_size * row.avg_price,
      pnl: (status === 'OPEN' ? row.total_pnl : row.realized_pnl) ?? null,
    });
  }
  return {
    name: rows.find((row) => row.name?.trim())?.name ?? '',
    positions,
    ...(resolvedPositions.length ? { resolvedPositions } : {}),
    nextCursor: page.pagination.next_cursor,
  };
}

// A caller with its own shared backoff can defer the whole scan.
export class PolymarketReadDeferred extends Error {
  constructor(public readonly until: number) {
    super('POLYMARKET_READ_DEFERRED');
    this.name = 'PolymarketReadDeferred';
  }
}

export async function fetchPolymarketRead(url: URL, fetchImpl: typeof fetch = fetch) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let response: Response;
    try {
      response = await fetchImpl(url, { signal: AbortSignal.timeout(3_500), redirect: 'error' });
    } catch (error) {
      if (attempt > 0 || (error instanceof Error && error.name === 'PolymarketReadDeferred'))
        throw error;
      await delay(250);
      continue;
    }
    if (response.ok) return response;
    const transient = [429, 500, 502, 503, 504].includes(response.status);
    const retryAfter = response.headers.get('Retry-After');
    const wait =
      retryAfter === null
        ? 350
        : /^\d+$/.test(retryAfter)
          ? Number(retryAfter) * 1000
          : Math.max(0, Date.parse(retryAfter) - Date.now());
    await response.body?.cancel();
    if (attempt > 0 || !transient || !Number.isFinite(wait) || wait > 1_500) {
      throw new Error(`POLYMARKET_UPSTREAM_${response.status}`);
    }
    await delay(Math.max(250, wait));
  }
  throw new Error('POLYMARKET_UPSTREAM_UNAVAILABLE');
}
