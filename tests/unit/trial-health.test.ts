import { afterEach, describe, expect, it, vi } from 'vitest';
import { collect, marketData } from '../../apps/worker/src/polymarket-trial.js';
import { savePulse, systemProbe, type Pulse } from '../../apps/worker/src/trial-pulse.js';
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
  it('persists fresh readings across successive 40s cycles and stops on abort', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.stubEnv('MONITORING_ENABLED', 'true');
    const controller = new AbortController();
    try {
      let backup = 'ready';
      const fetcher = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementation(async () => Response.json({ lastRun: backup, backup: 'ready' }));
      const latest = systemProbe(controller.signal);
      await vi.waitFor(() => expect(latest()?.backup).toBe('ready'), { interval: 5 });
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
