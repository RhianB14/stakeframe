import { z } from 'zod';

const tag = z.object({ slug: z.string().min(1).max(100), label: z.string().min(1).max(100) });
const eventsSchema = z.array(z.object({ slug: z.string(), tags: z.array(tag).nullish() })).max(25);
type Tag = z.infer<typeof tag>;

export function createPolymarketMarketTags() {
  const cache = new Map<string, { tags: Tag[]; expires: number }>();
  let warming = false;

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
        eventsSchema.parse(await response.json()).map((event) => [event.slug, event.tags ?? []]),
      );
      for (const slug of slugs) {
        const tags = result.get(slug) ?? [];
        cache.delete(slug);
        cache.set(slug, { tags, expires: Date.now() + (tags.length ? 3600_000 : 60_000) });
      }
    } catch {
      for (const slug of slugs)
        cache.set(slug, { tags: cache.get(slug)?.tags ?? [], expires: Date.now() + 30_000 });
    } finally {
      for (const slug of cache.keys()) {
        if (cache.size <= 1_000) break;
        cache.delete(slug);
      }
    }
  }

  return function tagsOf(slugs: string[]) {
    const missing = [...new Set(slugs)]
      .filter(
        (slug) => /^[a-z\d-]{1,160}$/i.test(slug) && (cache.get(slug)?.expires ?? 0) <= Date.now(),
      )
      .slice(0, 75);
    if (!warming && missing.length) {
      warming = true;
      void Promise.all(
        [missing.slice(0, 25), missing.slice(25, 50), missing.slice(50)]
          .filter((batch) => batch.length)
          .map(load),
      ).finally(() => {
        warming = false;
      });
    }
    return (slug: string) => cache.get(slug)?.tags ?? [];
  };
}
