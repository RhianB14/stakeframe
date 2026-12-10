import { polymarketPaperTokenPattern, type RealPosition } from '@stakeframe/shared';
import { z } from 'zod';

const marketSchema = z.object({
  clobTokenIds: z.string(),
  gameStartTime: z.string().nullish(),
  events: z.array(z.object({ startTime: z.string().nullish() })).nullish(),
});

function instant(value?: string | null) {
  if (!value) return;
  // Gamma also returns PostgreSQL timestamps such as "2026-12-10 09:00:00+00".
  const normalized = value.replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00');
  if (!z.iso.datetime({ offset: true }).safeParse(normalized).success) return;
  const timestamp = Date.parse(normalized);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : undefined;
}

export async function lookupGameStarts(tokens: string[]) {
  const url = new URL('https://gamma-api.polymarket.com/markets');
  url.searchParams.set('closed', 'any');
  url.searchParams.set('limit', String(tokens.length));
  for (const token of tokens) url.searchParams.append('clob_token_ids', token);
  const response = await fetch(url, { signal: AbortSignal.timeout(4000), redirect: 'error' });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('POLYMARKET_SCHEDULE_UNAVAILABLE');
  }
  const starts = new Map<string, string>();
  const rows = z
    .array(z.unknown())
    .max(tokens.length)
    .parse(await response.json());
  for (const row of rows) {
    const market = marketSchema.safeParse(row);
    if (!market.success) continue;
    const { gameStartTime, events, clobTokenIds } = market.data;
    const game = instant(gameStartTime);
    const event = events?.length === 1 ? instant(events[0]?.startTime) : undefined;
    if (game && event && game !== event) continue;
    const start = game ?? event;
    if (!start) continue;
    try {
      for (const id of z.array(z.string()).parse(JSON.parse(clobTokenIds))) {
        if (tokens.includes(id)) starts.set(id, start);
      }
    } catch {
      // A malformed market must not invalidate other matches in the batch.
    }
  }
  return starts;
}

// Each executor cycle reads a fresh snapshot. Warm the cache off the trading path
// and attach confirmed times on the next read or authenticated executor write.
export function createGameSchedule() {
  const cache = new Map<string, { start: string | undefined; expires: number }>();
  let loading = false;
  async function load(tokens: string[]) {
    loading = true;
    try {
      const starts = await lookupGameStarts(tokens).catch(() => new Map<string, string>());
      for (const token of tokens) {
        const start = starts.get(token);
        cache.delete(token);
        cache.set(token, { start, expires: Date.now() + (start ? 3_600_000 : 60_000) });
      }
      for (const token of cache.keys()) {
        if (cache.size <= 2000) break;
        cache.delete(token);
      }
    } finally {
      loading = false;
    }
  }

  return (entries: RealPosition[]) => {
    const missing = new Set<string>();
    const now = Date.now();
    for (const row of entries) {
      if (row.timing || !polymarketPaperTokenPattern.test(row.token)) continue;
      const token = BigInt(row.token).toString();
      const cached = cache.get(token);
      if (!cached || cached.expires <= now) {
        if (missing.size < 25) missing.add(token);
      } else if (cached.start) {
        row.timing = {
          startsAt: cached.start,
          phase: row.at < Date.parse(cached.start) ? 'pregame' : 'unknown',
        };
      }
    }
    if (!loading && missing.size) void load([...missing]);
  };
}
