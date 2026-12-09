import {
  polymarketEventSourceSchema,
  type PolymarketSourceEvent,
  type PolymarketSourceEventTag as Tag,
} from '@stakeframe/shared';

function startInstant(value: string | null | undefined) {
  if (!value || !/[T ]\d{2}:\d{2}/.test(value)) return undefined;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : undefined;
}

export function createPolymarketMarketTags({
  ttlMs = 60_000,
  cacheLimit = 1_000,
  readResponse = (response: Response): Promise<unknown> => response.json(),
} = {}) {
  const cache = new Map<
    string,
    { tags: Tag[]; event?: PolymarketSourceEvent | undefined; expires: number }
  >();
  let warming: Promise<void> | undefined;

  async function load(slugs: string[]) {
    const url = new URL('https://gamma-api.polymarket.com/events');
    url.searchParams.set('limit', String(slugs.length));
    for (const slug of slugs) url.searchParams.append('slug', slug);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(4_000), redirect: 'error' });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error('POLYMARKET_TAGS_UNAVAILABLE');
      }
      const body = await readResponse(response);
      // A bounded reader can request smaller batches by returning undefined.
      if (body === undefined && slugs.length > 1) {
        const midpoint = Math.ceil(slugs.length / 2);
        await load(slugs.slice(0, midpoint));
        await load(slugs.slice(midpoint));
        return;
      }
      const result = new Map(
        polymarketEventSourceSchema.parse(body).map((event) => [event.slug, event]),
      );
      for (const slug of slugs) {
        const event = result.get(slug);
        const tags = event?.tags ?? [];
        cache.delete(slug);
        cache.set(slug, { tags, event, expires: Date.now() + ttlMs });
      }
    } catch {
      for (const slug of slugs)
        cache.set(slug, {
          ...cache.get(slug),
          tags: cache.get(slug)?.tags ?? [],
          expires: Date.now() + 30_000,
        });
    } finally {
      for (const slug of cache.keys()) {
        if (cache.size <= cacheLimit) break;
        cache.delete(slug);
      }
    }
  }

  return async function tagsOf(slugs: string[]) {
    await warming;
    const missing = [...new Set(slugs)]
      .filter(
        (slug) => /^[a-z\d-]{1,160}$/i.test(slug) && (cache.get(slug)?.expires ?? 0) <= Date.now(),
      )
      .slice(0, 75);
    if (!warming && missing.length) {
      warming = Promise.all(
        [missing.slice(0, 25), missing.slice(25, 50), missing.slice(50)]
          .filter((batch) => batch.length)
          .map(load),
      )
        .then(() => undefined)
        .finally(() => {
          warming = undefined;
        });
    }
    await warming;
    return (slug: string, timestamp: number, token: string) => {
      const cached = cache.get(slug);
      const market = cached?.event?.markets?.find((item) =>
        item.clobTokenIds?.match(/"([0-9]+)"/g)?.includes('"' + token + '"'),
      );
      const starts = startInstant(cached?.event?.startTime) ?? startInstant(market?.gameStartTime);
      const ends = Date.parse(cached?.event?.finishedTimestamp ?? '');
      const at = timestamp * 1000;
      const timing =
        starts === undefined
          ? undefined
          : {
              startsAt: new Date(starts).toISOString(),
              phase:
                at < starts
                  ? ('pregame' as const)
                  : (Number.isFinite(ends) && at < ends) ||
                      (cached?.event?.live && Date.now() - at < 120_000)
                    ? ('live' as const)
                    : ('unknown' as const),
            };
      const fee =
        market?.feesEnabled === false
          ? { rate: 0, exponent: 1 }
          : (market?.feeSchedule ?? undefined);
      const series = cached?.event?.series?.[0];
      return {
        tags: cached?.tags ?? [],
        league: series?.slug ?? cached?.event?.seriesSlug,
        leagueLabel: series?.title,
        marketType: market?.sportsMarketType,
        eventDate: cached?.event?.eventDate ?? undefined,
        timing,
        fee,
      };
    };
  };
}
