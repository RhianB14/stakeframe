import { createHash } from 'node:crypto';
import type { Trade } from './polymarket-trial.js';
import type { Pulse } from './trial-pulse.js';

type Span = { from: number; to: number; cursor?: string };
type Job = { spans: Span[]; failures: number; opened: number; partial?: boolean };
export type Recovery = {
  since: number;
  repaired: number;
  unresolved: number;
  pending: Job[];
  lastRepair?: number;
  lastLoss?: number;
  lastFailure?: number;
  unsafeThrough?: number;
  resumeAt?: number;
  sales: Record<string, number>;
  coverageDrops?: Record<string, number>;
};
// A 15-minute queue can finish well after the original signal's digest.
// Keep only counts per five-minute decision window, like the 48h pulse history.
export function recordCoverageDrops(state: Recovery, now: number, count: number) {
  const window = Math.floor(now / 300000) * 300000;
  if (count > 0) {
    const buckets = (state.coverageDrops ??= {});
    buckets[window] = (buckets[window] ?? 0) + count;
  }
  if (state.coverageDrops)
    for (const key of Object.keys(state.coverageDrops))
      if (Number(key) <= window - 48 * 3600000) delete state.coverageDrops[key];
}
type Page = { rows: Trade[]; head: number; next?: string; stalled: boolean };
type Read = (url: string, signal: AbortSignal) => Promise<unknown>;

export async function readPage(
  roster: ReadonlyMap<string, unknown>,
  span: Span,
  signal: AbortSignal,
  read: Read,
): Promise<Page> {
  const params = new URLSearchParams({
    limit: '250',
    taker_only: 'false',
    start: String(span.from),
    end: String(span.to),
  });
  if (span.cursor) params.set('cursor', span.cursor);
  const result = (await read('https://data-api.polymarket.com/v2/trades?' + params, signal)) as {
    data: Trade[] | null;
    pagination: { next_cursor: string | null; has_more?: boolean };
  };
  const cursor = result?.pagination?.next_cursor;
  if (
    !Array.isArray(result?.data) ||
    !result.pagination ||
    typeof result.pagination !== 'object' ||
    !('next_cursor' in result.pagination) ||
    (cursor !== null && typeof cursor !== 'string') ||
    (!cursor && result.pagination.has_more)
  )
    throw Error('TRIAL_FEED_INVALID');
  let head = 0;
  const rows: Trade[] = [];
  for (const t of result.data) {
    if (!Number.isSafeInteger(t.timestamp) || t.timestamp > span.to || t.timestamp < span.from)
      continue;
    head = Math.max(head, t.timestamp);
    if (
      !roster.has(t.proxy_wallet?.toLowerCase()) ||
      !/^\d{1,78}$/.test(t.token_id) ||
      !(t.price > 0 && t.price <= 1) ||
      !['BUY', 'SELL'].includes(t.side)
    )
      continue;
    rows.push({ ...t, observedAt: Date.now() });
  }
  // The public feed may paginate *past* start and include rows newer than
  // end. Require a strictly older second on a descending page: more trades
  // at the exact boundary may still be on the following page.
  if (
    result.data.length &&
    result.data.at(-1)!.timestamp < span.from &&
    result.data.every(
      (t, i, records) =>
        Number.isSafeInteger(t.timestamp) && (!i || t.timestamp <= records[i - 1]!.timestamp),
    )
  ) {
    return { rows, head, stalled: false };
  }
  const stalled =
    !!cursor && (!result.data.length || cursor === span.cursor || cursor.length > 2048);
  return { rows, head, stalled, ...(cursor && !stalled ? { next: cursor } : {}) };
}

const livePages = 18;
export async function liveWindow(
  roster: ReadonlyMap<string, unknown>,
  from: number,
  to: number,
  signal: AbortSignal,
  read: Read,
  pulse?: Pulse,
) {
  const rows: Trade[] = [];
  let head = 0;
  const span: Span = { from, to };
  const cursors = new Set<string>();
  for (let n = 0; n < livePages; n++) {
    const page = await readPage(roster, span, signal, read);
    if (pulse) pulse.pages++;
    rows.push(...page.rows);
    head = Math.max(head, page.head);
    if (page.stalled || (page.next && cursors.has(page.next))) {
      delete span.cursor;
      break;
    }
    if (!page.next) return { rows: rows.sort(byTime), head, complete: true };
    cursors.add(page.next);
    span.cursor = page.next;
  }
  return { rows: rows.sort(byTime), head, complete: false, resume: span };
}
const byTime = (a: Trade, b: Trade) => a.timestamp - b.timestamp;
// Pending pages can be repaired. A permanently missing range must never
// authorize an entry, even after the last pending cursor has been removed.
export function entryCoverage(state: Recovery, second: number) {
  if (second <= (state.unsafeThrough ?? 0)) return 'lost';
  return state.pending.some((job) => second <= job.spans[0]!.to) ? 'waiting' : 'complete';
}
const saleKey = (t: Trade) =>
  createHash('sha256')
    .update(t.proxy_wallet.toLowerCase() + ':' + t.token_id)
    .digest('hex')
    .slice(0, 32);

// Keep the exact range while continuing a cursor. Split a stalled/invalid cursor
// into disjoint seconds, newest first. A one-second burst still needs pagination.
function divide(job: Job) {
  const part = job.spans[0]!;
  if (part.from === part.to) {
    delete part.cursor;
    return false;
  }
  const mid = Math.floor((part.from + part.to) / 2);
  job.spans.splice(0, 1, { from: mid + 1, to: part.to }, { from: part.from, to: mid });
  return true;
}

export async function recoverWindows(
  previous: Recovery | null,
  roster: ReadonlyMap<string, unknown>,
  feed: Awaited<ReturnType<typeof liveWindow>>,
  missedFrom: number | undefined,
  from: number,
  now: number,
  pulse: Pulse,
  signal: AbortSignal,
  read: Read,
) {
  const state: Recovery = previous
    ? structuredClone(previous)
    : {
        since: now,
        repaired: 0,
        unresolved: 0,
        pending: [],
        sales: {},
      };
  const second = Math.floor(now / 1000);
  const pending = state.pending;
  const rows: Trade[] = [];
  function lost(through: number) {
    state.unsafeThrough = Math.max(state.unsafeThrough ?? 0, through);
    state.unresolved++;
    state.lastLoss = now;
    pulse.unresolved = (pulse.unresolved ?? 0) + 1;
  }
  // A historical outage can be arbitrarily long. Never turn the live loop
  // into an unbounded historical scan or mark abandoned time as repaired.
  const gap = !!feed.resume || missedFrom !== undefined;
  if (gap) {
    // A scheduled retry allows the next live read to advance. Keep feed_at
    // reserved for actual observations, never a synthetic heartbeat.
    state.resumeAt = second;
    const spans: Span[] = [];
    if (feed.resume) spans.push(feed.resume);
    if (missedFrom !== undefined && missedFrom < from) {
      spans.push({ from: missedFrom, to: from - 1 });
    }
    // A long outage cannot invalidate a resumable live cursor. Still
    // flag that original window as unresolved once its fresh part finishes.
    const partial = (spans.at(-1)?.from ?? second) < second - 21600;
    if (partial) {
      const older = spans.pop()!;
      state.unsafeThrough = Math.max(state.unsafeThrough ?? 0, older.to);
    }
    if (!spans.length) lost(from - 1);
    else {
      const job = { spans, failures: 0, opened: now, partial };
      if (feed.resume && !feed.resume.cursor) divide(job);
      pending.unshift(job);
    }
  }
  while (pending.length > 24 || (pending.length && now - pending.at(-1)!.opened >= 21600000)) {
    lost(pending.pop()!.spans[0]!.to);
  }

  // A failed historical request must never roll back current observations.
  // Spend only spare requests and a separate short timeout on the newest gap.
  const job = pending[0];
  if (job && !gap && pulse.pages < livePages) {
    const budget = AbortSignal.any([signal, AbortSignal.timeout(3500)]);
    const part = job.spans[0]!;
    const cursors = new Set<string>();
    for (let n = 0; n < 4 && pulse.pages < livePages; n++) {
      if (budget.aborted) break;
      let page: Page;
      try {
        page = await readPage(roster, part, budget, read);
        pulse.pages++;
      } catch {
        signal.throwIfAborted();
        state.lastFailure = now;
        pulse.recoveryFailed = true;
        job.failures++;
        if (part.cursor && job.failures === 2) divide(job);
        break;
      }
      if (page.stalled || (page.next && cursors.has(page.next))) {
        state.lastFailure = now;
        pulse.recoveryFailed = true;
        if (!divide(job)) job.failures++;
        break;
      }
      if (part.cursor) cursors.add(part.cursor);
      rows.push(...page.rows);
      if (!page.next) {
        job.failures = 0;
        job.spans.shift();
        if (!job.spans.length) {
          pending.shift();
          if (job.partial) lost(part.from - 1);
          else {
            state.repaired++;
            state.lastRepair = now;
            pulse.repaired = 1;
          }
        }
        break;
      }
      part.cursor = page.next;
    }
    if (job.failures >= 5) {
      lost(job.spans[0]!.to);
      pending.shift();
    }
  }
  // Retain only recent sell timestamps while an earlier buy could surface.
  // A later gap, a missing sale history or an unfinished page precludes a fill.
  if (job || rows.length) {
    for (const trade of [...feed.rows, ...rows])
      if (trade.side === 'SELL') {
        const key = saleKey(trade);
        state.sales[key] = Math.max(state.sales[key] ?? 0, trade.timestamp);
      }
    for (const [key, at] of Object.entries(state.sales))
      if (at <= second - 900) delete state.sales[key];
    if (Object.keys(state.sales).length > 2048) {
      state.sales = {};
      state.unsafeThrough = second;
    }
    for (const t of rows) {
      t.recovered = true;
      if (t.side === 'BUY') {
        if ((state.sales[saleKey(t)] ?? 0) >= t.timestamp)
          t.recoveryBlock = 'Tipster vendeu antes da recuperação';
        else if (entryCoverage(state, t.timestamp) === 'lost')
          t.recoveryBlock = 'Cobertura posterior ainda incompleta';
      }
    }
  }
  if (!pending.length) state.sales = {};
  return { state, rows: rows.sort(byTime) };
}
