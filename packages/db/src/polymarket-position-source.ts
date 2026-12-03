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
): Promise<PolymarketProfile> {
  const url = new URL('https://data-api.polymarket.com/v2/positions');
  url.search = new URLSearchParams({ user: wallet, status, limit: '50' }).toString();
  if (cursor) url.searchParams.set('cursor', cursor);
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(8_000), redirect: 'error' });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('POLYMARKET_POSITIONS_UNAVAILABLE');
  }
  const page = polymarketSourcePositionPageSchema.parse(await response.json());
  const rows = page.data ?? [];
  if (rows.some((row) => row.proxy_wallet.toLowerCase() !== wallet.toLowerCase())) {
    throw new Error('POLYMARKET_POSITION_WALLET_MISMATCH');
  }
  return {
    name: rows.find((row) => row.name?.trim())?.name ?? '',
    positions: rows.map((row) => ({
      tokenId: row.token_id,
      title: row.title || 'Mercado sem título',
      outcome: row.outcome || '—',
      eventSlug: row.event_slug ?? '',
      activityAt: row.last_event_at ?? null,
      entryPrice: row.avg_price ?? null,
      currentPrice: status === 'OPEN' ? (row.current_price ?? null) : null,
      entryCost:
        status === 'OPEN'
          ? (row.entry_cost_usdc ?? null)
          : row.total_size == null || row.avg_price == null
            ? null
            : row.total_size * row.avg_price,
      pnl: (status === 'OPEN' ? row.total_pnl : row.realized_pnl) ?? null,
    })),
    nextCursor: page.pagination.next_cursor,
  };
}
