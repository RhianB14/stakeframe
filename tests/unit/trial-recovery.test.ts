import { describe, expect, it, vi } from 'vitest';
import {
  entryCoverage,
  liveWindow,
  recordCoverageDrops,
  recoverWindows,
  type Recovery,
} from '../../apps/worker/src/trial-recovery.js';
import { collectionNotice, trialDigest } from '../../apps/worker/src/trial-reports.js';
import type { Pulse } from '../../apps/worker/src/trial-pulse.js';

const signal = new AbortController().signal;
const roster = new Map([['a', {}]]);
const pulse = (): Pulse => ({
  outcome: 'ok',
  pages: 0,
  metadata: 0,
  books: 0,
  reportFailed: false,
});
const trade = (id: number, timestamp = 100, side = 'BUY') => ({
  id: String(id),
  timestamp,
  side,
  token_id: '123',
  size: 10,
  price: 0.5,
  proxy_wallet: 'a',
});
const page = (data: unknown[], next: string | null = null) => ({
  data,
  pagination: { next_cursor: next },
});
const empty = { complete: true, rows: [], head: 0 };
const gap = { ...empty, complete: false, resume: { from: 95, to: 100, cursor: 'busy' } };
const resume = (
  state: Recovery | null,
  read: (url: string) => Promise<unknown>,
  p = pulse(),
  at = 110000,
) => recoverWindows(state, roster, empty, undefined, 101, at, p, signal, read);

describe('trial gap recovery', () => {
  it('counts decisions once per five-minute bucket and expires them after 48 hours', async () => {
    const { state } = await resume(null, async () => page([]));
    recordCoverageDrops(state, 120000, 2);
    recordCoverageDrops(state, 299999, 1);
    recordCoverageDrops(state, 300000, 1);
    expect(state.coverageDrops).toEqual({ 0: 3, 300000: 1 });
    recordCoverageDrops(state, 48 * 3600000, 0);
    expect(state.coverageDrops).toEqual({ 300000: 1 });
  });
  it('reads 5,750 trades at the same second in bounded batches, preserving the cursor across restarts', async () => {
    const read = vi.fn(async (url: string) => {
      const params = new URL(url).searchParams;
      expect([params.get('start'), params.get('end')]).toEqual(['95', '100']);
      const n = Number(params.get('cursor') ?? 0);
      return page(
        Array.from({ length: 250 }, (_, i) => trade(n * 250 + i)),
        n === 22 ? null : String(n + 1),
      );
    });
    const p = pulse();
    const live = await liveWindow(roster, 95, 100, signal, read, p);
    expect(live.rows).toHaveLength(4500);
    const a = await recoverWindows(null, roster, live, undefined, 95, 100000, p, signal, read);
    expect(read).toHaveBeenCalledTimes(18);
    expect(a.state.pending[0]?.spans[0]?.cursor).toBe('18');
    const b = await resume(JSON.parse(JSON.stringify(a.state)), read);
    expect(b.rows).toHaveLength(1000);
    expect(b.rows.some((row) => row.recoveryBlock)).toBe(false);
    expect(entryCoverage(b.state, 100)).toBe('waiting');
    expect(entryCoverage(b.state, 101)).toBe('complete');
    expect(b.state.pending[0]?.spans[0]?.cursor).toBe('22');
    expect(a.state.pending[0]?.spans[0]?.cursor).toBe('18');
    const c = await resume(JSON.parse(JSON.stringify(b.state)), read);
    expect(entryCoverage(c.state, 100)).toBe('complete');
    expect(entryCoverage({ ...c.state, unsafeThrough: 100 }, 100)).toBe('lost');
    expect(new Set([...live.rows, ...b.rows, ...c.rows].map((t) => t.id)).size).toBe(5750);
    expect(c.state).toMatchObject({ pending: [], repaired: 1, unresolved: 0 });
    expect(read).toHaveBeenCalledTimes(23);
  });
  it('enforces local time bounds on a feed that ignores start/end and keeps ties across pages', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(page([trade(1, 106), trade(2, 99), trade(3, 95)], 'more'))
      .mockResolvedValueOnce(page([trade(4, 95), trade(5, 94)], 'past'));
    const live = await liveWindow(roster, 95, 100, signal, read);
    expect(live.complete).toBe(true);
    expect(live.head).toBe(99);
    expect(live.rows.map((t) => t.id)).toEqual(['3', '4', '2']);
    expect(read).toHaveBeenCalledTimes(2);
    await expect(
      liveWindow(roster, 95, 100, signal, async () => ({
        data: [],
        pagination: { has_more: true, next_cursor: null },
      })),
    ).rejects.toThrow('TRIAL_FEED_INVALID');
  });
  it('bisects a repeated cursor without dropping a boundary and respects the live budget', async () => {
    const p = pulse();
    const live = await liveWindow(roster, 95, 100, signal, async () => page([trade(1)], 'loop'), p);
    expect(p.pages).toBe(2);
    const a = await recoverWindows(null, roster, live, undefined, 95, 100000, p, signal, vi.fn());
    expect(a.state.pending[0]?.spans).toEqual([
      { from: 98, to: 100 },
      { from: 95, to: 97 },
    ]);
    const read = vi.fn(async () => page([trade(1, 98), trade(2, 97)]));
    await resume(a.state, read, { ...pulse(), pages: 18 });
    expect(read).not.toHaveBeenCalled();
    const b = await resume(a.state, read);
    expect(b.rows.map((t) => t.timestamp)).toEqual([98]);
    expect(b.state.repaired).toBe(0);
    const c = await resume(b.state, read);
    expect(c.rows.map((t) => t.timestamp)).toEqual([97]);
    expect(c.state.repaired).toBe(1);
  });
  it('records exhaustion, a stale cursor and a second failure without dropping live work', async () => {
    const read = vi.fn(async () => {
      throw Error('503');
    });
    const a = await recoverWindows(null, roster, gap, undefined, 95, 100000, pulse(), signal, read);
    let state = a.state;
    for (let n = 0; n < 5; n++) {
      const p = pulse();
      state = (await resume(state, read, p)).state;
      expect(p.recoveryFailed).toBe(true);
    }
    expect(state).toMatchObject({ pending: [], repaired: 0, unresolved: 1 });
    const b = await recoverWindows(state, roster, empty, 100, 300, 1200000, pulse(), signal, read);
    expect(b.state.pending[0]?.spans).toEqual([{ from: 100, to: 299 }]);
    const c = await resume(b.state, read, pulse(), 23000000);
    expect(c.state).toMatchObject({ pending: [], repaired: 0, unresolved: 2 });
  });
  it('does not enter after a newer sale or assume an incomplete page is safe', async () => {
    const read = async () => page([trade(5, 96)]);
    const feed = await liveWindow(roster, 95, 100, signal, async () =>
      page([trade(1, 99, 'SELL')]),
    );
    const a = await recoverWindows(
      null,
      roster,
      { ...gap, rows: feed.rows },
      undefined,
      95,
      100000,
      pulse(),
      signal,
      read,
    );
    const b = await resume(a.state, read);
    expect(b.rows[0]).toMatchObject({
      recovered: true,
      recoveryBlock: 'Tipster vendeu antes da recuperação',
    });
    expect(b.state.sales).toEqual({});
    const c = await resume({ ...a.state, sales: {} }, read);
    expect(c.rows[0]?.recoveryBlock).toBeUndefined();
  });
  it('announces collection events without an entry and stays quiet in a normal empty batch', () => {
    const sample = { failed: 0, partial: 0, repaired: 0, unresolved: 0, retries: 0, resumed: 0 };
    const digest = (collection: string) =>
      trialDigest([], 0, 300000, 'entry', 2412, 1000, 0, 0, {
        url: 'https://example.test',
        queued: 0,
        skipped: 0,
        collection,
      });
    expect(digest(collectionNotice(sample))).toEqual([]);
    expect(digest(collectionNotice({ ...sample, coverage: 159 }))[0]).toContain(
      'histórico incompleto ou tardio · 159',
    );
    const message = digest(collectionNotice({ ...sample, failed: 1, resumed: 1, repaired: 1 }));
    expect(message).toHaveLength(1);
    expect(message[0]).toContain('coleta retomada');
    expect(message[0]).toContain('relidas por completo');
  });
});
