import { z } from 'zod';

const eventSchema = z.object({
  category: z.string().nullish(),
  subcategory: z.string().nullish(),
  tags: z.array(z.object({ slug: z.string().nullish(), label: z.string().nullish() })).nullish(),
});

type Category = 'SPORTS' | 'ESPORTS' | 'OTHER';

export function createPolymarketTipCategoryResolver(stop: AbortSignal) {
  const cache = new Map<string, { category: Category | undefined; expires: number }>();
  const pending = new Set<string>();

  async function load(slug: string) {
    let category: Category | undefined;
    try {
      const response = await fetch(
        new URL('/events/slug/' + slug, 'https://gamma-api.polymarket.com'),
        {
          redirect: 'error',
          signal: AbortSignal.any([stop, AbortSignal.timeout(2_000)]),
        },
      );
      if (!response.ok) {
        await response.body?.cancel();
        return;
      }
      const event = eventSchema.parse(await response.json());
      const tags = [
        event.category,
        event.subcategory,
        ...(event.tags ?? []).flatMap((tag) => [tag.slug, tag.label]),
      ].map((value) =>
        value
          ?.trim()
          .toLowerCase()
          .replace(/[^a-z]/g, ''),
      );
      category = tags.includes('esports')
        ? 'ESPORTS'
        : tags.includes('sports')
          ? 'SPORTS'
          : 'OTHER';
    } catch {
      // The next delivery cycle can retry classification while the trade is recent.
    } finally {
      pending.delete(slug);
      if (cache.size >= 1000) {
        const oldest = cache.keys().next();
        if (!oldest.done) cache.delete(oldest.value);
      }
      cache.set(slug, { category, expires: Date.now() + (category ? 3_600_000 : 15_000) });
    }
  }

  return (slug: string): Category | undefined => {
    if (stop.aborted || !/^[a-z\d-]{1,160}$/i.test(slug)) return undefined;
    const cached = cache.get(slug);
    if (cached && cached.expires > Date.now()) return cached.category;
    if (pending.size < 4 && !pending.has(slug)) {
      pending.add(slug);
      void load(slug);
    }
    return undefined;
  };
}
