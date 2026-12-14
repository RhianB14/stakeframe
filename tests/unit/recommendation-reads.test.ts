import { afterEach, expect, it, vi } from 'vitest';
import { fetchPolymarketRead } from '../../packages/db/src/polymarket-position-source.js';
import { recommendationReads } from '../../apps/worker/src/recommendation-reads.js';

afterEach(() => {
  vi.useRealTimers();
});
const url = new URL('https://example.test/positions');
it('shares Retry-After across pending reads and resumes only after the deadline', async () => {
  const now = Date.parse('2026-12-14T11:00:00Z');
  vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(now);
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'retry-after': '45' } }))
    .mockResolvedValueOnce(
      new Response(null, {
        status: 429,
        headers: { 'retry-after': new Date(now + 110000).toUTCString() },
      }),
    )
    .mockResolvedValue(new Response('ok'));
  const budget = recommendationReads(new AbortController().signal, send);
  const get = () => fetchPolymarketRead(url, budget.read);
  const a = get(),
    b = get();
  await expect(a).rejects.toMatchObject({ until: now + 45000 });
  await expect(b).rejects.toMatchObject({ name: 'PolymarketReadDeferred' });
  expect(send).toHaveBeenCalledTimes(1);
  vi.setSystemTime(now + 45000);
  await expect(get()).rejects.toMatchObject({ until: now + 110000 });
  expect(budget.remaining()).toBe(65000);
  vi.setSystemTime(now + 110000);
  await expect(get()).resolves.toMatchObject({ status: 200 });
  expect(send).toHaveBeenCalledTimes(3);
});
it('backs off progressively without a usable header and cancels queued slots', async () => {
  const now = Date.now();
  vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(now);
  const stop = new AbortController();
  const send = vi
    .fn<typeof fetch>()
    .mockImplementation(async () => new Response(null, { status: 429 }));
  const budget = recommendationReads(stop.signal, send);
  const read = () => budget.read(url);
  await expect(read()).rejects.toMatchObject({ name: 'PolymarketReadDeferred' });
  expect(budget.remaining()).toBeGreaterThanOrEqual(15000);
  vi.setSystemTime(now + budget.remaining());
  await expect(read()).rejects.toMatchObject({ name: 'PolymarketReadDeferred' });
  expect(budget.remaining()).toBeGreaterThanOrEqual(30000);
  vi.setSystemTime(Date.now() + budget.remaining());
  stop.abort();
  await expect(read()).rejects.toMatchObject({ name: 'AbortError' });
  expect(send).toHaveBeenCalledTimes(2);
});
