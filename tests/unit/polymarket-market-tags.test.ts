import { afterEach, expect, it, vi } from 'vitest';
import { IntegrationError, readJson } from '../../apps/worker/src/http.js';
import { createPolymarketMarketTags } from '../../packages/db/src/polymarket-market-tags.js';

afterEach(() => vi.unstubAllGlobals());

function marketEvent(slug: string) {
  return {
    slug,
    tags: [{ slug: 'basketball', label: 'Basquete' }],
    series: [{ slug: 'nba', title: 'NBA' }],
    markets: [
      {
        clobTokenIds: '["42","43"]',
        sportsMarketType: 'spread',
        feesEnabled: false,
      },
    ],
  };
}

function boundedTags() {
  return createPolymarketMarketTags({
    readResponse: (response) =>
      readJson(response, 384).catch((error: unknown) => {
        if (error instanceof IntegrationError && error.code === 'RESPONSE_TOO_LARGE')
          return undefined;
        throw error;
      }),
  });
}

it('evicts old events while keeping the latest market classifications available', async () => {
  const fetchEvents = vi.fn(async (url: URL) =>
    Response.json(url.searchParams.getAll('slug').map(marketEvent)),
  );
  vi.stubGlobal('fetch', fetchEvents);
  const tagsOf = createPolymarketMarketTags({ cacheLimit: 2 });

  await tagsOf(['one', 'two']);
  await tagsOf(['three']);
  const current = await tagsOf(['two', 'three']);
  expect(current('three', 0, '42')).toMatchObject({
    league: 'nba',
    leagueLabel: 'NBA',
    marketType: 'spread',
    fee: { rate: 0, exponent: 1 },
  });
  expect(fetchEvents).toHaveBeenCalledTimes(2);

  await tagsOf(['one']);
  expect(fetchEvents).toHaveBeenCalledTimes(3);
});

it('splits an oversized batch and preserves the classifications', async () => {
  const fetchEvents = vi.fn(async (url: URL) =>
    Response.json(url.searchParams.getAll('slug').map(marketEvent)),
  );
  vi.stubGlobal('fetch', fetchEvents);

  const tags = await boundedTags()(['one', 'two']);

  expect(fetchEvents).toHaveBeenCalledTimes(3);
  expect(tags('one', 0, '42')).toMatchObject({ league: 'nba', marketType: 'spread' });
  expect(tags('two', 0, '42')).toMatchObject({ league: 'nba', marketType: 'spread' });
});

it('falls back on a single oversized event and can still classify the next event', async () => {
  const fetchEvents = vi.fn(async (url: URL) => {
    const slug = url.searchParams.get('slug')!;
    if (slug === 'large') return new Response('x'.repeat(1024));
    return Response.json([marketEvent(slug)]);
  });
  vi.stubGlobal('fetch', fetchEvents);
  const tagsOf = boundedTags();

  const oversized = await tagsOf(['large']);
  expect(oversized('large', 0, '42').tags).toEqual([]);

  const next = await tagsOf(['normal']);
  expect(next('normal', 0, '42').tags).toEqual([{ slug: 'basketball', label: 'Basquete' }]);
});

it('uses a matching market start when the event has only a date and keeps date-only fixtures without an invented time', async () => {
  const event = marketEvent('cup');
  vi.stubGlobal('fetch', async () =>
    Response.json([
      {
        ...event,
        startTime: '2026-12-08',
        eventDate: '2026-12-08',
        markets: [{ ...event.markets[0], gameStartTime: '2026-12-09T01:30:00Z' }],
      },
    ]),
  );
  const lookup = await createPolymarketMarketTags()(['cup']);
  expect(lookup('cup', 0, '42')).toMatchObject({
    eventDate: '2026-12-08',
    timing: { startsAt: '2026-12-09T01:30:00.000Z', phase: 'pregame' },
  });
  expect(lookup('cup', 0, 'unmatched')).toMatchObject({
    eventDate: '2026-12-08',
    timing: undefined,
  });
});
