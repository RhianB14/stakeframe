import { afterEach, describe, expect, it, vi } from 'vitest';
import { collect, marketData } from '../../apps/worker/src/polymarket-trial.js';
import { type Pulse } from '../../apps/worker/src/trial-pulse.js';
const pulse = (): Pulse => ({
  outcome: 'processing',
  pages: 0,
  metadata: 0,
  books: 0,
  reportFailed: false,
});
const signal = new AbortController().signal;
describe('trial diagnostics', () => {
  afterEach(() => vi.restoreAllMocks());
  it('marks the pagination ceiling without reporting unknown profiles as entries', async () => {
    const p = pulse();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json({ data: [{ timestamp: 100 }], pagination: { next_cursor: 'more' } }),
    );
    expect(await collect(new Map(), 95, 100000, signal, p)).toMatchObject({
      complete: false,
      head: 100,
      rows: [],
    });
    expect(p.pages).toBe(18);
  });
  it('distinguishes a silent feed from an invalid reply', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch');
    fetcher.mockResolvedValueOnce(Response.json({ data: [], pagination: { next_cursor: null } }));
    expect(await collect(new Map(), 95, 100000, signal)).toMatchObject({
      complete: true,
      rows: [],
    });
    fetcher.mockResolvedValueOnce(Response.json({ error: 'unavailable' }));
    await expect(collect(new Map(), 95, 100000, signal)).rejects.toThrow('TRIAL_FEED_INVALID');
  });
  it('separates unavailable order books from empty markets and retries without trading', async () => {
    const p = pulse();
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    const first = await marketData(['123'], signal, p);
    expect(first.books.size).toBe(0);
    expect(p).toMatchObject({ books: 1, metadata: 0 });
    fetcher
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json([]));
    await marketData(['123'], signal, p);
    expect(p).toMatchObject({ books: 1, metadata: 1 });
    expect(
      fetcher.mock.calls.every(([u]) =>
        /^https:\/\/(gamma-api\.polymarket\.com\/markets\?|clob\.polymarket\.com\/books$)/.test(
          String(u),
        ),
      ),
    ).toBe(true);
  });
});
