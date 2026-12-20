import { afterEach, describe, expect, it, vi } from 'vitest';
import { collect, marketData } from '../../apps/worker/src/polymarket-trial.js';
import {
  prioritizeCollection,
  savePulse,
  systemProbe,
  type Pulse,
} from '../../apps/worker/src/trial-pulse.js';
const pulse = (): Pulse => ({
  outcome: 'processing',
  pages: 0,
  metadata: 0,
  books: 0,
  reportFailed: false,
});
const signal = new AbortController().signal;
describe('trial diagnostics', () => {
  it('gives the collector priority during restores, backups and slow cycles', () => {
    const idle = { cpu: null, ram: null, disk: null, backup: 'ready' };
    expect(prioritizeCollection(idle, 0, 10000)).toBe(false);
    expect(prioritizeCollection({ ...idle, restoring: true }, 0, 10000)).toBe(true);
    expect(prioritizeCollection({ ...idle, backup: 'running' }, 0, 10000)).toBe(true);
    expect(prioritizeCollection(undefined, 5000, 10000)).toBe(true);
    expect(prioritizeCollection(idle, 5001, 10000)).toBe(false);
  });
  afterEach(() => vi.restoreAllMocks());
  it('persists fresh readings across successive 40s cycles and stops on abort', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.stubEnv('MONITORING_ENABLED', 'true');
    const controller = new AbortController();
    try {
      let backup = 'ready';
      const fetcher = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementation(async () =>
          Response.json({ lastRun: backup, backup: 'ready', restoring: backup === 'ready' }),
        );
      const latest = systemProbe(controller.signal);
      await vi.waitFor(() => expect(latest()?.backup).toBe('ready'), { interval: 5 });
      expect(latest()?.restoring).toBe(true);
      const query = vi.fn().mockResolvedValue({});
      const db = { pool: { query } } as unknown as Parameters<typeof savePulse>[0];
      for (const state of ['running', 'ready', 'running']) {
        backup = state;
        await vi.advanceTimersByTimeAsync(40000);
        await vi.waitFor(() => expect(latest()?.backup).toBe(state), { interval: 5 });
        await savePulse(db, 'user', { ...pulse(), created: 123, outcome: 'ok' }, 40000, latest());
        expect(query.mock.lastCall?.[1].slice(-4)).toEqual([
          state,
          expect.toBeOneOf([null, expect.any(Number)]),
          expect.any(Number),
          expect.any(Number),
        ]);
      }
      controller.abort();
      const count = fetcher.mock.calls.length;
      await vi.advanceTimersByTimeAsync(40000);
      expect(fetcher).toHaveBeenCalledTimes(count);
      expect(latest()).toBeUndefined();
    } finally {
      controller.abort();
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });
  it('marks the pagination ceiling without reporting unknown profiles as entries', async () => {
    const p = pulse();
    let page = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json({ data: [{ timestamp: 100 }], pagination: { next_cursor: 'more' + ++page } }),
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
  it('recovers a transient metadata failure once without repeating the book or any trade', async () => {
    const p = pulse();
    const log = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(
        Response.json([{ clobTokenIds: '["123","456"]', closed: false, feesEnabled: false }]),
      );
    const result = await marketData(['123'], signal, p);
    expect(result.markets.get('123')?.closed).toBe(false);
    expect(p.metadata).toBe(0);
    expect(log).toHaveBeenCalledWith('POLYMARKET_TRIAL_METADATA_RECOVERED');
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(fetcher.mock.calls[2]![0]).toEqual(fetcher.mock.calls[0]![0]);
    expect(fetcher.mock.calls.filter(([, opt]) => opt?.method === 'POST')).toHaveLength(1);
  });
  it('does not retry a rate limit, a permanent error or a provider-directed delay', async () => {
    const p = pulse();
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(new Response(null, { status: 400 }))
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(new Response(null, { status: 503, headers: { 'Retry-After': '2' } }))
      .mockResolvedValueOnce(Response.json([]));
    const before = Date.now();
    const result = await marketData(
      Array.from({ length: 81 }, (_, i) => String(i)),
      signal,
      p,
    );
    expect(fetcher).toHaveBeenCalledTimes(6);
    expect(p.metadata).toBe(3);
    expect(result.failedMetadata.size).toBe(81);
    expect(result.retryFrom.get('0')).toBeGreaterThanOrEqual(before + 60000);
    expect(result.retryFrom.get('40')).toBe(Infinity);
    expect(result.retryFrom.get('80')).toBeGreaterThanOrEqual(before + 2000);
  });
  it('waits for both providers and rejects ambiguous books for the same selection', async () => {
    const until = Math.ceil(Date.now() / 1000) * 1000 + 80000;
    const book = { asset_id: '123', min_order_size: '1', asks: [{ price: '0.5', size: '20' }] };
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '10' } }))
      .mockResolvedValueOnce(
        new Response(null, {
          status: 503,
          headers: { 'Retry-After': new Date(until).toUTCString() },
        }),
      )
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(Response.json([book, book]));
    expect((await marketData(['123'], signal, pulse())).retryFrom.get('123')).toBe(until);
    expect((await marketData(['123'], signal, pulse())).ambiguous.has('123')).toBe(true);
  });
  it('limits retries across batches and stops when the trial is cancelled', async () => {
    const p = pulse();
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).includes('gamma-api')) throw new TypeError('fetch failed');
      return Response.json([]);
    });
    await marketData(
      Array.from({ length: 41 }, (_, i) => String(i)),
      signal,
      p,
    );
    expect(fetcher).toHaveBeenCalledTimes(5);
    expect(p.metadata).toBe(2);
    const controller = new AbortController();
    const run = marketData(['123'], controller.signal, pulse());
    controller.abort();
    await run;
    expect(fetcher).toHaveBeenCalledTimes(7);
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
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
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
