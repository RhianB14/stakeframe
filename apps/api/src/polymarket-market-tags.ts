import { z } from 'zod';

const tag = z.object({ slug: z.string().min(1).max(100), label: z.string().min(1).max(100) });
const eventSchema = z.object({
  slug: z.string(),
  tags: z.array(tag).nullish(),
  startTime: z.string().nullish(),
  finishedTimestamp: z.string().nullish(),
  live: z.boolean().nullish(),
  markets: z
    .array(
      z.object({
        clobTokenIds: z.string().nullish(),
        gameStartTime: z.string().nullish(),
        feesEnabled: z.boolean().nullish(),
        feeSchedule: z
          .object({ rate: z.number().min(0).max(1), exponent: z.number().min(0).max(10) })
          .nullish(),
      }),
    )
    .nullish(),
});
const eventsSchema = z.array(eventSchema).max(25);
type Tag = z.infer<typeof tag>;

export function createPolymarketMarketTags() {
  const cache = new Map<
    string,
    { tags: Tag[]; event?: z.infer<typeof eventSchema> | undefined; expires: number }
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
      const result = new Map(
        eventsSchema.parse(await response.json()).map((event) => [event.slug, event]),
      );
      for (const slug of slugs) {
        const event = result.get(slug);
        const tags = event?.tags ?? [];
        cache.delete(slug);
        cache.set(slug, { tags, event, expires: Date.now() + 60_000 });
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
        if (cache.size <= 1_000) break;
        cache.delete(slug);
      }
    }
  }

  return async function tagsOf(slugs: string[]) {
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
      const starts = Date.parse(cached?.event?.startTime ?? market?.gameStartTime ?? '');
      const ends = Date.parse(cached?.event?.finishedTimestamp ?? '');
      const at = timestamp * 1000;
      const timing = !Number.isFinite(starts)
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
      return { tags: cached?.tags ?? [], timing, fee };
    };
  };
}
