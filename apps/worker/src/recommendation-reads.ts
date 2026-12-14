import { setTimeout as delay } from 'node:timers/promises';
import { PolymarketReadDeferred } from '@stakeframe/db';

// Scoped to the recommendation catalog. The live signal feed, order books
// and executor have separate budgets and must never wait for this scan.
export function recommendationReads(stop: AbortSignal, request: typeof fetch = fetch) {
  let next = 0,
    until = 0,
    strikes = 0;
  const read: typeof fetch = async (input, options) => {
    const signal = AbortSignal.any([stop, ...(options?.signal ? [options.signal] : [])]);
    if (until > Date.now()) throw new PolymarketReadDeferred(until);
    const slot = Math.max(next, Date.now());
    next = slot + 250;
    const wait = slot - Date.now();
    if (wait > 0) await delay(wait, undefined, { signal });
    signal.throwIfAborted();
    if (until > Date.now()) throw new PolymarketReadDeferred(until);
    const response = await request(input, { ...options, signal });
    if (response.status !== 429) return response;
    const header = response.headers.get('retry-after')?.trim() ?? '';
    const now = Date.now();
    const suggested = /^\d+$/.test(header) ? now + Number(header) * 1000 : Date.parse(header);
    if (until <= now) strikes = Math.min(6, strikes + 1);
    const fallback = now + 15000 * 2 ** (strikes - 1) + Math.floor(Math.random() * 2000);
    until = Math.max(
      until,
      fallback,
      Number.isFinite(new Date(suggested).getTime()) ? suggested : 0,
    );
    await response.body?.cancel().catch(() => undefined);
    throw new PolymarketReadDeferred(until);
  };
  return {
    read,
    remaining: () => Math.max(0, until - Date.now()),
    success() {
      if (Date.now() >= until) strikes = 0;
    },
  };
}
