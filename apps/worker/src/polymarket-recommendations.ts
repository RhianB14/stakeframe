import { setTimeout as delay } from 'node:timers/promises';
import {
  createPolymarketMarketTags,
  createPolymarketRecommendationStore,
  readPolymarketProfile,
  PolymarketReadDeferred,
  type Database,
} from '@stakeframe/db';
import {
  calculateRecommendationHistory,
  classifyRecommendationMarket,
  recommendationStart,
  type PolymarketProfile,
  type RecommendationPosition,
} from '@stakeframe/shared';
import { IntegrationError, readJson } from './http.js';

import { recommendationReads } from './recommendation-reads.js';

const maxHistoryPages = 24;
const profilesPerCycle = 2;
const pollMs = 8_000;
const rescanMs = 15 * 60_000;
const metadataCacheLimit = 256;
const maxMetadataResponseBytes = 4 * 1024 * 1024;

export function startPolymarketRecommendations(database: Database, deferHistory = () => false) {
  const controller = new AbortController();
  const { signal } = controller;
  const store = createPolymarketRecommendationStore(database);
  // The database already saves token classifications across profiles and restarts.
  const marketTags = createPolymarketMarketTags({
    ttlMs: 6 * 60 * 60_000,
    cacheLimit: metadataCacheLimit,
    readResponse: (response) =>
      readJson(response, maxMetadataResponseBytes).catch((error: unknown) => {
        if (error instanceof IntegrationError && error.code === 'RESPONSE_TOO_LARGE')
          return undefined;
        throw error;
      }),
  });
  const budget = recommendationReads(signal);
  const { read } = budget;

  async function collect(claim: Awaited<ReturnType<typeof store.claim>>[number]) {
    const now = Date.now();
    const start = recommendationStart(now, 60);
    // Never replace a cached profile with zero open positions on a rate limit.
    const current = await readPolymarketProfile(claim.wallet, 'OPEN', undefined, read);
    const rows: PolymarketProfile['positions'] = [];
    const visited = new Set<string>();
    let cursor: string | null = null;
    let ordered = true;
    let coveredFrom: number | null = null;
    let name = '';
    for (let page = 0; page < maxHistoryPages; page++) {
      signal.throwIfAborted();
      if (cursor && visited.has(cursor)) break;
      if (cursor) visited.add(cursor);
      const profile = await readPolymarketProfile(
        claim.wallet,
        'CLOSED',
        cursor ?? undefined,
        read,
        start,
      );
      name ||= profile.name;
      for (const row of profile.positions) {
        if (row.activityAt !== null) {
          if (coveredFrom !== null && row.activityAt > coveredFrom) ordered = false;
          coveredFrom = Math.min(coveredFrom ?? row.activityAt, row.activityAt);
        }
        rows.push(row);
      }
      cursor = profile.nextCursor;
      if (!cursor) break;
    }

    name ||= current.name;
    const open = [...current.positions, ...(current.resolvedPositions ?? [])];
    const observed = [...rows, ...open];
    const classified = await store.classifyMarkets([
      ...new Set(observed.map(({ tokenId }) => tokenId)),
    ]);
    const pending = observed.filter(({ tokenId }) => {
      const existing = classified.get(tokenId);
      return !existing?.sport || !existing.league || !existing.market;
    });
    const slugs = [...new Set(pending.map(({ eventSlug }) => eventSlug).filter(Boolean))];
    for (let offset = 0; offset < slugs.length; offset += 75) {
      signal.throwIfAborted();
      const chunk = slugs.slice(offset, offset + 75);
      const group = new Set(chunk);
      const marketOf = await marketTags(chunk);
      for (const row of pending) {
        if (!group.has(row.eventSlug)) continue;
        classified.set(
          row.tokenId,
          classifyRecommendationMarket(
            row,
            marketOf(row.eventSlug, row.activityAt ?? 0, row.tokenId),
          ),
        );
      }
    }
    const classify = (row: PolymarketProfile['positions'][number]): RecommendationPosition => ({
      ...row,
      ...(classified.get(row.tokenId) ?? classifyRecommendationMarket(row)),
    });
    signal.throwIfAborted();
    await store.save(claim, {
      name,
      now,
      coveredFrom,
      markets: classified,
      metrics: calculateRecommendationHistory(rows.map(classify), {
        now,
        coveredFrom,
        ordered,
        exhausted: !cursor,
        openPositions: open.map(classify),
      }),
    });
  }

  // Rebuild at most one small batch per cycle, outside the signal/HTTP path.
  // A busy database must never hold up the next reservation or cancel a collection.
  let filling: Promise<void> | undefined;
  let fillAt = 0;
  function fillSummaries() {
    if (filling || Date.now() < fillAt || signal.aborted || deferHistory()) return;
    filling = store
      .backfillSummaries()
      .then((count) => {
        fillAt = count ? 0 : Date.now() + rescanMs;
      })
      .catch(() => {
        fillAt = Date.now() + 60_000;
        if (!signal.aborted) console.warn('POLYMARKET_RECOMMENDATION_SUMMARY_RETRY');
      })
      .finally(() => {
        filling = undefined;
      });
  }

  const running = (async () => {
    let seedAt = 0;
    let turn = 0;
    while (!signal.aborted) {
      // Yield before reserving work. Already claimed profiles complete normally.
      if (deferHistory()) {
        await delay(pollMs, undefined, { signal }).catch(() => undefined);
        continue;
      }
      const began = Date.now();
      try {
        if (Date.now() >= seedAt) {
          try {
            await store.seed(signal);
            seedAt = Date.now() + rescanMs;
          } catch {
            // A slow ranking scan must not prevent refresh of already known wallets.
            seedAt = Date.now() + 60_000;
            if (!signal.aborted) console.warn('POLYMARKET_RECOMMENDATION_SEED_FAILED');
          }
          if (signal.aborted) break;
        }
        if (budget.remaining()) {
          await delay(Math.min(budget.remaining(), 60000), undefined, { signal }).catch(
            () => undefined,
          );
          continue;
        }
        // A scan can take long enough for a slow signal cycle or backup to start.
        if (deferHistory()) {
          await delay(pollMs, undefined, { signal }).catch(() => undefined);
          continue;
        }
        // Three priority batches, one recovery batch and one oldest-first.
        // Each falls back to due work without increasing traffic.
        const claims = await store.claim(
          profilesPerCycle,
          turn === 4 ? 'oldest' : turn === 2 ? 'retry' : 'priority',
        );
        if (claims.length) turn = (turn + 1) % 5;
        await Promise.allSettled(
          claims.map(async (claim) => {
            try {
              await collect(claim);
              budget.success();
            } catch (error) {
              if (signal.aborted) return;
              if (error instanceof PolymarketReadDeferred) {
                await store
                  .defer(claim, error.until)
                  .catch(() => console.warn('POLYMARKET_RECOMMENDATION_RETRY_NOT_SCHEDULED'));
                console.warn(
                  'POLYMARKET_RECOMMENDATION_RATE_LIMITED',
                  Math.ceil(budget.remaining() / 1000),
                );
                return;
              }
              await store
                .fail(claim)
                .catch(() => console.warn('POLYMARKET_RECOMMENDATION_RETRY_NOT_SCHEDULED'));
              console.warn('POLYMARKET_RECOMMENDATION_HISTORY_UNAVAILABLE');
            }
          }),
        );
        fillSummaries();
      } catch {
        if (!signal.aborted) console.warn('POLYMARKET_RECOMMENDATION_WORKER_UNAVAILABLE');
      }
      await delay(Math.max(1000, pollMs - (Date.now() - began)), undefined, { signal }).catch(
        () => undefined,
      );
    }
  })();

  return {
    async stop() {
      controller.abort();
      await running;
      await filling;
    },
  };
}
