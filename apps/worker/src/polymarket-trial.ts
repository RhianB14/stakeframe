import {
  auditCredit,
  entryDepth,
  observeLots,
  shadowExit,
  shadowQuote,
  startAudit,
  type Audit,
} from './trial-lab.js';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { captureTrialGroup, type Database, readPolymarketProfile } from '@stakeframe/db';
import {
  btcRound,
  capitalStakes,
  cashDecline,
  liquidityDecline as liquidityReason,
  oddsDecline,
  expiredLiquidity,
  fullLiquidity,
  type AlternativeFill,
  type AuditFill,
  type CapitalQuote,
  paperBookFill,
  paperBookExit,
  polymarketPaperBooksSchema,
  type MarketSchedule,
  type PaperFee,
  type TrialDataRetry,
  trialCoverageWait as coverageWait,
} from '@stakeframe/shared';
import {
  entryCoverage,
  liveWindow,
  recordCoverageDrops,
  recoverWindows,
  type Recovery,
} from './trial-recovery.js';
import { sendTrialReports } from './trial-reports.js';
import { prioritizeCollection, savePulse, systemProbe, type Pulse } from './trial-pulse.js';
import {
  classifyTrial,
  gammaMarketsUrl,
  recoverTrialMarkets,
  schedulePatch,
  trialMarkets,
  type TrialMarket,
} from './trial-markets.js';
import type { PolymarketTelegramConfig } from './polymarket-telegram.js';

export type Rules = {
  stake: number;
  minOdd: number;
  maxOdd: number;
  maxOddDrop: number;
  paperCapital: number;
  paperUniverse: number;
  autoSell999: number;
  minExitPrice: number;
  maxExposure: number;
  maxOpen: number;
  telegramChatId: number;
};
type Participant = { wallet: string; userName: string; groups: string[] };
export type Trade = {
  recovered?: boolean;
  recoveryBlock?: string;
  observedAt?: number;
  transaction_hash?: string;
  size?: number | string;
  id?: string;
  proxy_wallet: string;
  token_id: string;
  timestamp: number;
  title: string;
  event_slug: string;
  price: number;
  side: 'BUY' | 'SELL';
  outcome: string;
};
type Account = { cash: number; exposure: number; open: number };
export type PickRow = {
  wallet: string;
  cycle?: number;
  previousSettled?: number;
  name: string;
  token: string;
  market: string;
  side: string;
  category: string;
  slug: string;
  signal: number;
  lab?: Audit;
  signalId?: string;
  recovered?: boolean;
  auditMarket?: TrialMarket;
  waitReason?: string;
  alternative?: AlternativeFill;
  auditFill?: AuditFill;
  dataRetry?: TrialDataRetry;
  price: number;
  fee?: PaperFee;
  entryFee?: number;
  at?: number;
  odd?: number;
  stake?: number;
  fees?: number;
  received?: number;
  filled?: number;
  exit?: boolean;
  fingerprint?: string;
  lastSell?: number;
  pnl?: number;
  settled?: number;
  reason?: string;
  start?: string;
  schedule?: MarketSchedule['schedule'];
  startObserved?: number;
  exitQuote?: { at: number; proceeds: number; price: number };
};
export type Book = ReturnType<typeof polymarketPaperBooksSchema.parse>[number];
// Indicative full exit only. Never reuse a bid that funded a partial sale.
function markTrial(p: PickRow, book: Book | undefined, at: number) {
  delete p.exitQuote;
  if (!book?.bids || !p.at || !p.fee || !p.stake || !p.odd || p.settled || p.filled) return;
  const shares = p.stake * p.odd;
  const quote = paperBookExit(book.bids, shares, Number(book.min_order_size), 0, p.fee);
  if (quote && quote.filled + 1e-9 >= shares)
    p.exitQuote = { at, proceeds: quote.proceeds, price: quote.proceeds / shares };
}
const waits = 900000;
const queueLimit = 250;
const dataDelays = [15000, 45000, 120000];
const id = (p: PickRow) => p.wallet + ':' + p.token;
const epoch = (time: number) => Math.floor(time / 1000);
export { classifyTrial };
export function tryEntry(
  p: PickRow,
  r: Rules,
  account: Account,
  book: Book,
  fee: PaperFee,
  now: number,
  record?: (quote: CapitalQuote) => void,
) {
  if (p.lab?.round && now >= p.lab.round + 300000) {
    p.waitReason = 'Rodada de Bitcoin encerrada';
    return;
  }
  if (
    p.at ||
    p.signal > now ||
    now - p.signal >= waits ||
    p.price <= 0 ||
    r.stake <= 0 ||
    1 / p.price < r.minOdd - 1e-9 ||
    1 / p.price > r.maxOdd + 1e-9
  )
    return;
  const fill = paperBookFill(
    book.asks,
    r.stake,
    Number(book.min_order_size),
    r.minOdd,
    r.maxOdd,
    r.maxOddDrop > 0 ? 1 / p.price - r.maxOddDrop : 0,
    fee,
  );
  if (!fill.odd) {
    p.waitReason = fill.reason ?? 'Sem execução no livro';
    // Only the trial audit can request an alternative. It never changes the
    // price, the queue deadline or the decision of the original attempt.
    if (record && (fill.reason === liquidityReason || fill.reason === oddsDecline)) {
      // Capture only the first funded full-size quote. This is not an order
      // or a reservation. Keep the marginal level, not just the average price.
      if (!p.auditFill) {
        let floor = 0;
        const test = paperBookFill(
          book.asks,
          r.stake,
          Number(book.min_order_size),
          1,
          Infinity,
          0,
          fee,
          (value) => {
            floor = value;
          },
        );
        if (test.odd && test.fees !== undefined && floor >= 1) {
          const cost = r.stake + test.fees;
          if (
            cost <= account.cash + 1e-9 &&
            (!r.maxOpen || account.open < r.maxOpen) &&
            (!r.maxExposure || account.exposure + cost <= r.maxExposure + 1e-9)
          ) {
            p.auditFill = { at: now, stake: r.stake, odd: test.odd, fees: test.fees, floor };
          }
        }
      }
      const cause = fill.reason === oddsDecline ? 'odds' : 'liquidity';
      if (p.alternative?.cause !== cause) {
        const alternatives = cause === 'odds' ? [r.stake] : [2.5, 1].filter((v) => v < r.stake);
        for (const stake of alternatives) {
          const alt = paperBookFill(
            book.asks,
            stake,
            Number(book.min_order_size),
            r.minOdd,
            cause === 'odds' ? Infinity : r.maxOdd,
            r.maxOddDrop > 0 ? 1 / p.price - r.maxOddDrop : 0,
            fee,
          );
          if (!alt.odd || alt.fees === undefined) continue;
          const cost = stake + alt.fees;
          if (
            cost > account.cash + 1e-9 ||
            (r.maxOpen > 0 && account.open >= r.maxOpen) ||
            (r.maxExposure > 0 && account.exposure + cost > r.maxExposure + 1e-9)
          )
            continue;
          p.alternative = { cause, at: now, stake, odd: alt.odd, fees: alt.fees };
          break;
        }
      }
    }
    return;
  }
  delete p.alternative;
  delete p.auditFill;
  const fees = fill.fees ?? 0,
    cost = r.stake + fees;
  const otherLimit =
    (r.maxOpen > 0 && account.open >= r.maxOpen) ||
    (r.maxExposure > 0 && account.exposure + cost > r.maxExposure + 1e-9);
  // Price each stake independently, before any debit. A smaller trade can
  // fail the share minimum or reach a different price level and fee.
  if (record)
    record({
      at: now,
      sequence: 0,
      cash: account.cash,
      stake: r.stake,
      odd: fill.odd,
      fees,
      otherLimit,
      maxOpen: r.maxOpen,
      maxExposure: r.maxExposure,
      fills: capitalStakes.flatMap((stake) => {
        const alternative =
          stake === r.stake
            ? fill
            : paperBookFill(
                book.asks,
                stake,
                Number(book.min_order_size),
                r.minOdd,
                r.maxOdd,
                r.maxOddDrop > 0 ? 1 / p.price - r.maxOddDrop : 0,
                fee,
              );
        return alternative.odd
          ? [{ stake, odd: alternative.odd, fees: alternative.fees ?? 0 }]
          : [];
      }),
    });
  if (cost > account.cash + 1e-9 || otherLimit) {
    p.waitReason =
      cost > account.cash + 1e-9
        ? cashDecline
        : r.maxOpen > 0 && account.open >= r.maxOpen
          ? 'Limite de posições'
          : 'Limite de exposição';
    return;
  }
  delete p.waitReason;
  account.cash -= cost;
  account.open++;
  account.exposure += cost;
  Object.assign(p, { at: now, stake: r.stake, odd: fill.odd, fee, fees, entryFee: fees });
}
export function closeTrial(p: PickRow, now: number, payout?: number, book?: Book, limit = 0) {
  if (!p.at || p.settled || !p.odd || !p.stake || !p.fee) return;
  const shares = p.odd * p.stake,
    remaining = shares - (p.filled ?? 0);
  const before = { filled: p.filled ?? 0, received: p.received ?? 0, fees: p.fees ?? 0 };
  if (payout !== undefined) {
    p.received = (p.received ?? 0) + remaining * payout;
    p.reason = 'Resultado oficial';
  } else {
    if (!book?.bids) return;
    const fill = paperBookExit(book.bids, remaining, Number(book.min_order_size), limit, p.fee);
    if (!fill || fill.fingerprint === p.fingerprint) return;
    const gross = paperBookExit(book.bids, remaining, Number(book.min_order_size), limit)!;
    p.fees = (p.fees ?? 0) + gross.proceeds - fill.proceeds;
    p.received = (p.received ?? 0) + gross.proceeds;
    p.filled = (p.filled ?? 0) + fill.filled;
    p.fingerprint = fill.fingerprint;
    if (shares - p.filled > 1e-9) {
      auditCredit(p, now, before, false);
      return;
    }
    p.reason = p.exit ? 'Saída do tipster' : 'Venda a 99,9%';
  }
  auditCredit(p, now, before, payout !== undefined);
  p.settled = now;
  p.pnl = p.received - p.stake - (p.fees ?? 0);
}
const marketSchema = z.object({
  slug: z.string().nullish(),
  clobTokenIds: z.string(),
  feesEnabled: z.boolean().nullish(),
  feeSchedule: z
    .object({ rate: z.number().min(0).max(1), exponent: z.number().min(0).max(10) })
    .nullish(),
  closed: z.boolean(),
  resolutionStatus: z.string().nullish(),
  umaResolutionStatus: z.string().nullish(),
  outcomePrices: z.string().nullish(),
});
type Market = {
  auditMarket?: TrialMarket;
  round?: number;
  closed: boolean;
  fee: PaperFee | undefined;
  payout: number | undefined;
  timing?: MarketSchedule;
};
class PublicDataError extends Error {
  readonly transient: boolean;
  readonly retryFrom: number;
  constructor(reply: Response) {
    super('TRIAL_PUBLIC_DATA_' + reply.status);
    const temporary = [408, 500, 502, 503, 504].includes(reply.status);
    const after = reply.headers.get('retry-after');
    this.transient = temporary && after === null;
    // No immediate transport retry for throttling or a provider-directed pause.
    if (!temporary && reply.status !== 429) this.retryFrom = Infinity;
    else if (after === null) this.retryFrom = reply.status === 429 ? Date.now() + 60000 : 0;
    else {
      const until = /^\d+$/.test(after) ? Date.now() + Number(after) * 1000 : Date.parse(after);
      this.retryFrom = Number.isFinite(until) ? until : Infinity;
    }
  }
}
export async function read(url: string, signal: AbortSignal, body?: string) {
  const reply = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(5500)]),
    ...(body ? { body, method: 'POST', headers: { 'content-type': 'application/json' } } : {}),
  });
  if (!reply.ok) {
    await reply.body?.cancel();
    throw new PublicDataError(reply);
  }
  return reply.json();
}
export async function marketData(
  tokens: string[],
  signal: AbortSignal,
  pulse?: Pulse,
  metadataOnly = false,
) {
  const markets = new Map<string, Market>();
  const books = new Map<string, Book>();
  const bookTimes = new Map<string, number>();
  const retryFrom = new Map<string, number>();
  const failedMetadata = new Set<string>();
  const ambiguous = new Set<string>();
  // Give the mass trial a single extra public GET per cycle. A provider outage
  // must not multiply the timeout by the number of batches or replay books.
  let retryAvailable = !!pulse;
  async function metadata(url: string) {
    try {
      return await read(url, signal);
    } catch (error) {
      const transient =
        error instanceof PublicDataError
          ? error.transient
          : error instanceof TypeError || (error instanceof Error && error.name === 'TimeoutError');
      if (!retryAvailable || signal.aborted || !transient) throw error;
      retryAvailable = false;
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(1100)]);
      await delay(120, undefined, { signal: deadline });
      deadline.throwIfAborted();
      const response = await read(url, deadline);
      if (Array.isArray(response)) console.info('POLYMARKET_TRIAL_METADATA_RECOVERED');
      return response;
    }
  }
  for (let i = 0; i < tokens.length; i += 40) {
    const slice = tokens.slice(i, i + 40);
    let observed = 0;
    const [gamma, levels] = await Promise.allSettled([
      metadata(gammaMarketsUrl(slice)),
      metadataOnly
        ? Promise.resolve([])
        : read(
            'https://clob.polymarket.com/books',
            signal,
            JSON.stringify(slice.map((token_id) => ({ token_id }))),
          ).then((value) => {
            observed = Date.now();
            return value;
          }),
    ]);
    if (pulse) {
      if (levels.status === 'rejected' || !Array.isArray(levels.value)) pulse.books++;
      if (gamma.status === 'rejected' || !Array.isArray(gamma.value)) pulse.metadata++;
    }
    for (const result of [gamma, levels]) {
      if (result.status !== 'rejected' || !(result.reason instanceof PublicDataError)) continue;
      for (const token of slice)
        retryFrom.set(token, Math.max(retryFrom.get(token) ?? 0, result.reason.retryFrom));
    }
    if (levels.status === 'fulfilled' && Array.isArray(levels.value))
      for (const row of levels.value) {
        const result = polymarketPaperBooksSchema.safeParse([row]);
        const book = result.data?.[0];
        if (book && slice.includes(book.asset_id)) {
          if (books.has(book.asset_id)) ambiguous.add(book.asset_id);
          books.set(book.asset_id, book);
          bookTimes.set(book.asset_id, observed);
        }
      }
    if (gamma.status !== 'fulfilled' || !Array.isArray(gamma.value)) {
      for (const token of slice) failedMetadata.add(token);
      continue;
    }
    const schedules = new Map<string, MarketSchedule>();
    const evidence = trialMarkets(gamma.value, slice, Date.now(), schedules);
    for (const row of gamma.value) {
      try {
        const m = marketSchema.parse(row);
        const ids = z.array(z.string()).min(2).parse(JSON.parse(m.clobTokenIds));
        if (new Set(ids).size !== ids.length) continue;
        const states = [m.resolutionStatus, m.umaResolutionStatus].filter((x) => x?.trim());
        let prices: number[] = [];
        if (
          m.closed &&
          states.length &&
          states.every((x) => x?.trim().toLowerCase() === 'resolved') &&
          m.outcomePrices
        ) {
          const out = z
            .array(z.union([z.number(), z.string().regex(/^\d+(\.\d+)?$/)]))
            .parse(JSON.parse(m.outcomePrices))
            .map(Number);
          if (
            out.length === ids.length &&
            out.every((x) => x >= 0 && x <= 1) &&
            Math.abs(out.reduce((a, b) => a + b, 0) - 1) < 1e-6
          )
            prices = out;
        }
        const fee =
          m.feesEnabled === false ? { rate: 0, exponent: 1 } : (m.feeSchedule ?? undefined);
        const round = btcRound(m.slug ?? '');
        ids.forEach((token, index) => {
          if (markets.has(token) && slice.includes(token)) ambiguous.add(token);
          if (slice.includes(token))
            markets.set(token, {
              ...(evidence.has(token) ? { auditMarket: evidence.get(token)! } : {}),
              ...(round ? { round } : {}),
              closed: m.closed,
              fee,
              payout: prices[index],
              ...(schedules.has(token) ? { timing: schedules.get(token)! } : {}),
            });
        });
      } catch {
        continue;
      }
    }
  }
  return { markets, books, bookTimes, retryFrom, ambiguous, failedMetadata };
}

// The audit only follows official resolutions. Reuse the strict resolution
// parser without requesting order books or slowing down the feed loop.
export async function resolveCapital(db: Database, uid: string, signal: AbortSignal) {
  const { rows } = await db.pool.query<{ token: string; version: string }>(
    `select m.token,t.created_at::text as version from integration.trial_capital_market m
    join integration.polymarket_trial t using(user_id)
    join core.onboarding_state c using(user_id)
    where m.user_id=$1 and m.resolved_at is null and m.checked_at<=now()-interval '1 minute'
      and c.polymarket_paper_state#>>'{state,startedAt}' is not null
      and c.polymarket_paper_state#>>'{state,real,requestedAt}' is null
      and (c.polymarket_paper_state#>>'{state,settings,paperUniverse}')::int>0
    order by m.checked_at,m.token limit 40`,
    [uid],
  );
  if (!rows.length || signal.aborted) return;
  const { markets, ambiguous } = await marketData(
    rows.map((r) => r.token),
    signal,
    undefined,
    true,
  );
  signal.throwIfAborted();
  await db.pool.query(
    `update integration.trial_capital_market m set checked_at=now(),payout=x.payout,
    resolved_at=case when x.payout is not null then now() end
    from jsonb_to_recordset($2::jsonb) x(token text,payout numeric)
    join integration.polymarket_trial t on t.user_id=$1 and t.created_at=$3::timestamptz
    where m.user_id=t.user_id and m.token=x.token and m.resolved_at is null`,
    [
      uid,
      JSON.stringify(
        rows.map(({ token }) => ({
          token,
          payout: ambiguous.has(token) ? undefined : markets.get(token)?.payout,
        })),
      ),
      rows[0]!.version,
    ],
  );
}

export async function collect(
  roster: Map<string, Participant>,
  since: number,
  now: number,
  signal: AbortSignal,
  pulse?: Pulse,
) {
  return liveWindow(roster, since, epoch(now), signal, read, pulse);
}
type Session = {
  revision: string | null;
  recovery: Recovery | null;
  started: number;
  rules: Rules;
  seen: number;
  last: number;
  created: Date;
};
type Cursor = { roster?: Map<string, Participant>; version?: number };
export async function confirmTrialExits(
  wallet: string,
  rows: PickRow[],
  now: number,
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch,
) {
  const pending = rows.filter((p) => p.wallet === wallet && p.at && p.lastSell && !p.exit);
  if (!pending.length) return;
  const from = Math.min(...pending.map((p) => epoch(p.lastSell!)));
  const budget = AbortSignal.any([signal, AbortSignal.timeout(6000)]);
  const readPage: typeof fetch = (input, init) =>
    fetchImpl(input, {
      ...init,
      signal: AbortSignal.any([budget, ...(init?.signal ? [init.signal] : [])]),
    });
  const seen = new Set<string>();
  let cursor: string | undefined;
  // Keep the signal for the next cycle if a page fails or pagination stalls.
  while (!budget.aborted) {
    const closed = await readPolymarketProfile(wallet, 'CLOSED', cursor, readPage, from).catch(
      () => null,
    );
    if (!closed || budget.aborted) return;
    for (const p of pending) {
      if (
        closed.positions.some(
          (t) =>
            t.tokenId === p.token &&
            t.activityAt !== null &&
            t.activityAt >= epoch(Math.max(p.at!, p.lastSell!)),
        )
      )
        p.exit = true;
    }
    if (pending.every((p) => p.exit)) return;
    if (!closed.nextCursor) {
      for (const p of pending) if (!p.exit && now - p.lastSell! > 120000) delete p.lastSell;
      return;
    }
    cursor = closed.nextCursor;
    if (seen.has(cursor)) return;
    seen.add(cursor);
  }
}
export async function trialTick(
  db: Database,
  config: PolymarketTelegramConfig,
  signal: AbortSignal,
  cache: Cursor = {},
  probe?: ReturnType<typeof systemProbe>,
) {
  const pulse: Pulse = {
    outcome: 'processing',
    pages: 0,
    metadata: 0,
    books: 0,
    reportFailed: false,
  };
  const began = performance.now();
  const deadline = AbortSignal.timeout(90000);
  let report: (() => Promise<void>) | undefined;
  try {
    const committed = await processTick(
      db,
      config,
      AbortSignal.any([signal, deadline]),
      cache,
      pulse,
      (send) => {
        report = send;
      },
    );
    if (!committed && !deadline.aborted) delete pulse.created;
    if (!committed && deadline.aborted) throw Error('TRIAL_TIMEOUT');
  } catch (error) {
    if (deadline.aborted) pulse.outcome = 'timeout';
    throw error;
  } finally {
    if (!signal.aborted && pulse.created !== undefined) {
      // Prepare the already elapsed window only after releasing the collector's
      // transaction. Still attempt deliveries if the public feed is down.
      if (report)
        await report().catch(() => {
          pulse.reportFailed = true;
          console.warn('TRIAL_REPORT_RETRY');
        });
      try {
        // Do not report a repair from a rolled-back cycle.
        if (['processing', 'timeout', 'feed'].includes(pulse.outcome)) {
          delete pulse.repaired;
          delete pulse.unresolved;
        }
        await savePulse(db, config.recipientUserId, pulse, performance.now() - began, probe?.());
      } catch {
        console.warn('TRIAL_PULSE_UNAVAILABLE');
      }
    }
  }
}

async function processTick(
  db: Database,
  config: PolymarketTelegramConfig,
  signal: AbortSignal,
  cache: Cursor,
  pulse: Pulse,
  afterCollection: (send: () => Promise<void>) => void,
) {
  const uid = config.recipientUserId;
  const selectSession = `select (s#>>'{startedAt}')::bigint::float8 started,s->'settings' rules,
 t.heartbeat::text revision,t.feed_recovery recovery,t.feed_at::float8 seen,t.last_report::float8 last,t.created_at created from integration.polymarket_trial t
 join core.onboarding_state c using(user_id) cross join lateral(select c.polymarket_paper_state->'state' s) v
 where t.user_id=$1 and s->>'startedAt' is not null and s#>>'{real,requestedAt}' is null and (s#>>'{settings,paperUniverse}')::int>0`;
  const session = (await db.pool.query<Session>(selectSession, [uid])).rows[0];
  if (!session) return;
  const { started, rules, seen, created } = session;
  pulse.created = created.getTime();
  if (!cache.roster || cache.version !== created.getTime()) {
    const roster = (
      await db.pool.query<{ roster: Participant[] }>(
        'select roster from integration.polymarket_trial where user_id=$1',
        [uid],
      )
    ).rows[0]!.roster;
    // A previous worker may have accepted entries after the schema migration
    // and before this version started. Reconcile that deployment window once.
    await db.pool.query(
      `insert into integration.polymarket_trial_signal as s(user_id,wallet,token,signal_at,signal_id,stage,detail)
       select user_id,wallet,token,(data->>'signal')::bigint,data->>'signal','entered',
         jsonb_build_object('market',data->>'market','side',data->>'side','price',data->'price',
           'category',data->>'category','at',data->'at','odd',data->'odd','legacy',true)
       from integration.polymarket_trial_pick
       where user_id=$1 and stage<>'queue' and data->>'signal' is not null and not (data?'signalId')
       on conflict(user_id,wallet,token,signal_id) do update set stage='entered',detail=excluded.detail
       where s.stage='queued'`,
      [uid],
    );
    cache.roster = new Map(roster.map((t) => [t.wallet.toLowerCase(), t]));
    cache.version = created.getTime();
  }
  const roster = cache.roster;
  if (roster.size !== rules.paperUniverse || !(rules.paperCapital > 0)) throw Error('TRIAL_CONFIG');
  const now = Date.now();
  afterCollection(() =>
    sendTrialReports(
      db,
      config,
      session.last,
      created.getTime(),
      now,
      rules.telegramChatId,
      rules.paperCapital,
      roster.size,
      rules,
    ),
  );
  const cursor = Math.max(seen, session.recovery?.resumeAt ?? 0);
  const from = Math.max(Math.ceil(started / 1000), cursor - 6, epoch(now) - 900);
  if (from > epoch(now)) return;
  pulse.outcome = 'feed';
  const feed = await collect(roster, from, now, signal, pulse);
  pulse.outcome = 'processing';
  // Pagination only covers the requested window. A stale cursor can leave a
  // hole before that window even if the provider returned every page.
  const truncated = (cursor || Math.ceil(started / 1000)) < epoch(now) - 900;
  const gap = !feed.complete || truncated;
  const { state: recovery, rows: recovered } = await recoverWindows(
    session.recovery,
    roster,
    feed,
    truncated ? Math.max(Math.ceil(started / 1000), cursor) : undefined,
    from,
    now,
    pulse,
    signal,
    read,
  );
  const missingBefore = feed.complete ? (epoch(now) - 900) * 1000 : now + 1000;
  const picks = new Map<string, PickRow>(),
    sales = new Map<string, number>();
  const observations = new Map<
    string,
    {
      wallet: string;
      token: string;
      signal: number;
      id: string;
      stage: string;
      detail: Record<string, unknown>;
    }
  >();
  const quotes = new Map<PickRow, CapitalQuote>();
  const missingMarket = new Map<PickRow, 'failed' | 'unmatched'>();
  const alternativeTokens = new Set<string>();
  function observe(
    p: PickRow,
    stage: 'repeat' | 'queued' | 'skipped' | 'entered',
    reason?: string,
  ) {
    if (stage !== 'queued' && p.dataRetry) delete p.dataRetry.nextAt;
    const key = p.signalId ?? String(p.signal);
    const idKey = id(p) + ':' + key;
    if (stage === 'repeat' && observations.has(idKey)) return;
    const alternative =
      stage === 'skipped' &&
      p.alternative &&
      (p.alternative.cause === 'liquidity'
        ? reason === expiredLiquidity || reason === fullLiquidity
        : reason === oddsDecline)
        ? p.alternative
        : undefined;
    const auditFill =
      stage === 'skipped' &&
      (reason === oddsDecline || reason === expiredLiquidity || reason === fullLiquidity)
        ? p.auditFill
        : undefined;
    if (alternative || auditFill) alternativeTokens.add(p.token);
    observations.set(idKey, {
      wallet: p.wallet,
      token: p.token,
      signal: p.signal,
      id: key,
      stage,
      detail: {
        capital: quotes.get(p),
        auditFill,
        alternative,
        cycle: p.cycle,
        previousSettled: p.previousSettled,
        market: p.market,
        category: p.category,
        side: p.side,
        price: p.price,
        at: p.at,
        odd: p.odd,
        recovered: p.recovered,
        seen: p.lab?.seen,
        attempts: p.lab?.attempts,
        queuedAt: p.lab?.queuedAt,
        dataRetry: p.dataRetry,
        marketRead: missingMarket.get(p),
        reason,
      },
    });
  }
  const buys: PickRow[] = [];
  const candidates = new Map<string, PickRow[]>();
  const lots = new Map<string, Trade[]>();
  // Live candidates have priority over catch-up for the same selection.
  const blocked = new Map<string, string>();
  for (const t of [...feed.rows, ...recovered]) {
    const wallet = t.proxy_wallet.toLowerCase(),
      token = t.token_id;
    const key = wallet + ':' + token;
    if (!lots.has(key)) lots.set(key, []);
    lots.get(key)!.push(t);
    if (t.side === 'SELL') {
      sales.set(key, Math.max(sales.get(key) ?? 0, t.timestamp * 1000));
      continue;
    }
    if (
      t.timestamp * 1000 < started ||
      1 / t.price > rules.maxOdd + 1e-9 ||
      1 / t.price < rules.minOdd - 1e-9
    )
      continue;
    const slug = t.event_slug ?? '',
      market = t.title ?? slug;
    const candidate: PickRow = {
      wallet,
      token,
      market,
      slug,
      name: roster.get(wallet)!.userName || wallet,
      side: t.outcome ?? '',
      category: classifyTrial(slug, market),
      signal: t.timestamp * 1000,
      price: t.price,
      signalId: createHash('sha256')
        .update(JSON.stringify([t.timestamp, t.price, t.size, t.id, t.transaction_hash]))
        .digest('hex'),
    };
    if (t.recovered) {
      candidate.recovered = true;
      if (t.recoveryBlock) blocked.set(key + ':' + candidate.signalId, t.recoveryBlock);
    }
    startAudit(candidate, rules, t.observedAt ?? now);
    buys.push(candidate);
  }
  // Overlapping feed windows are deliberate. A rejected trade must never
  // become a fresh opportunity if balances or quotes change in the meantime.
  if (buys.length) {
    const known = await db.pool.query<{ wallet: string; token: string; signal_id: string }>(
      `select s.wallet,s.token,s.signal_id from integration.polymarket_trial_signal s
       join unnest($2::text[],$3::text[],$4::text[]) b(w,t,k)
         on s.wallet=b.w and s.token=b.t and s.signal_id=b.k where s.user_id=$1`,
      [uid, buys.map((p) => p.wallet), buys.map((p) => p.token), buys.map((p) => p.signalId)],
    );
    const seenSignals = new Set(
      known.rows.map((s) => s.wallet + ':' + s.token + ':' + s.signal_id),
    );
    for (const candidate of buys) {
      const key = id(candidate);
      if (seenSignals.has(key + ':' + candidate.signalId)) continue;
      seenSignals.add(key + ':' + candidate.signalId);
      if (candidate.recovered) {
        const reason =
          now - candidate.signal >= waits
            ? 'Prazo encerrado antes da recuperação'
            : now >= (btcRound(candidate.slug) ?? Infinity) + 300000
              ? 'Rodada de Bitcoin encerrada'
              : blocked.get(key + ':' + candidate.signalId);
        if (reason) {
          observe(candidate, 'skipped', reason);
          continue;
        }
      }
      observe(candidate, 'repeat', 'Seleção já acompanhada nesta carteira');
      const group = candidates.get(key);
      if (group) group.push(candidate);
      else candidates.set(key, [candidate]);
      if (!picks.has(key)) picks.set(key, candidate);
    }
  }
  const keys = [...new Set([...picks.keys(), ...sales.keys()])];
  const existing = (
    await db.pool.query<{ data: PickRow; stage: string; cycle: number }>(
      `with signals as (
 select split_part(k,':',1) w,split_part(k,':',2) t from unnest($2::text[]) k)
 select current_pick.* from signals cross join lateral (
   select data,stage,cycle from integration.polymarket_trial_pick
   where user_id=$1 and wallet=w and token=t order by cycle desc limit 1
 ) current_pick
 union all (select data,stage,cycle from integration.polymarket_trial_pick where user_id=$1 and stage='open' order by checked_at limit 160)
 union all (select data,stage,cycle from integration.polymarket_trial_pick where user_id=$1 and stage='open' and opened_at>now()-interval '70 seconds' order by checked_at limit 64)
 union all (select data,'lab',cycle from integration.polymarket_trial_pick where user_id=$1 and stage='closed' and data?'lab' and not (data->'lab'?'officialAt') order by checked_at limit 24)
 union all (select data,stage,cycle from integration.polymarket_trial_pick where user_id=$1 and stage='queue'
   and coalesce((data#>>'{dataRetry,nextAt}')::bigint,0)<=$3 order by checked_at limit 160)`,
      [uid, keys, now],
    )
  ).rows;
  const waiting = new Set<string>();
  const closedLab = new Map<string, PickRow>();
  for (const row of existing) {
    const key = id(row.data);
    // Shadow exits keep their own cycle. They can coexist with a new position
    // and must never evict it or receive its audit.
    if (row.stage === 'lab') {
      closedLab.set(key + ':' + row.cycle, row.data);
      continue;
    }
    if (row.stage === 'queue') waiting.add(id(row.data));
    if (!row.data.signalId) {
      const candidate = picks.get(id(row.data));
      if (candidate?.signal === row.data.signal && candidate.signalId)
        observations.delete(id(candidate) + ':' + candidate.signalId);
    }
    if (row.stage === 'closed') {
      picks.delete(key);
      const prior = row.data;
      const settled = prior.settled;
      // Only a completed leader exit resets the selection. Never buy again
      // after an official payout or an automatic target-price sale.
      if (
        prior.reason !== 'Saída do tipster' ||
        !settled ||
        !prior.at ||
        settled < prior.at ||
        prior.lab?.officialAt
      )
        continue;
      const next = candidates
        .get(key)
        ?.find((p) => p.signal > settled && p.signalId && p.signalId !== prior.signalId);
      if (next) {
        next.cycle = row.cycle + 1;
        next.previousSettled = settled;
        picks.set(key, next);
      }
    } else picks.set(id(row.data), row.data);
  }
  const expired: string[] = [];
  const deferred: PickRow[] = [];
  for (const [key, p] of picks) {
    const sell = sales.get(key);
    const roundExpired = now >= (btcRound(p.slug) ?? Infinity) + 300000;
    if (
      !p.at &&
      (now - p.signal >= waits || (sell && sell >= p.signal) || p.signal < started || roundExpired)
    ) {
      observe(
        p,
        'skipped',
        sell && sell >= p.signal
          ? 'Tipster vendeu antes da entrada'
          : roundExpired
            ? 'Rodada de Bitcoin encerrada'
            : p.waitReason === coverageWait
              ? 'Prazo encerrado antes da recuperação'
              : 'Prazo encerrado · ' + (p.waitReason ?? 'sem execução'),
      );
      expired.push(key);
      picks.delete(key);
      continue;
    }
    // A new buy can match the pending token during backoff. Preserve its
    // observed lot, but never move the deadline or turn it into a lookup.
    if (!p.at && p.dataRetry?.nextAt && p.dataRetry.nextAt > now) {
      observeLots(
        p,
        lots.get(key) ?? [],
        !p.recovered && feed.complete && (!truncated || p.signal >= missingBefore),
      );
      deferred.push(p);
      picks.delete(key);
      continue;
    }
    if (p.at && sell && sell >= p.at - 999) p.lastSell = Math.max(sell, p.lastSell ?? 0);
  }
  const queuedCount = new Map<string, number>();
  const walletQueue = await db.pool.query<{ wallet: string; n: number }>(
    `select wallet,count(*)::int n from integration.polymarket_trial_pick
    where user_id=$1 and stage='queue' and not (wallet||':'||token=any($2::text[])) group by wallet`,
    [uid, expired],
  );
  for (const row of walletQueue.rows) queuedCount.set(row.wallet, row.n);
  function decline(p: PickRow, reason: string) {
    observe(p, 'skipped', reason);
    const key = id(p);
    if (waiting.has(key)) {
      expired.push(key);
      queuedCount.set(p.wallet, (queuedCount.get(p.wallet) ?? 1) - 1);
    }
    picks.delete(key);
  }
  function unavailable(p: PickRow, reason: string) {
    const queued = waiting.has(id(p));
    const n = queuedCount.get(p.wallet) ?? 0;
    if (!queued && n >= queueLimit) return decline(p, 'Fila de entradas cheia · ' + reason);
    const permitted = retryFrom.get(p.token) ?? 0;
    if (!Number.isFinite(permitted)) return decline(p, reason + ' · consulta recusada');
    // Keep the regular liquidity rotation after a valid evaluation. A signal
    // missing its first complete quote gets only three deferred evaluations.
    if (!queued || (p.dataRetry && !p.lab?.queuedAt) || permitted > at) {
      const retry = (p.dataRetry ??= { reason, firstAt: at, retries: 0 });
      const delayMs = dataDelays[retry.retries];
      if (delayMs === undefined) return decline(p, reason + ' · tentativas esgotadas');
      const nextAt = Math.max(at + delayMs, permitted);
      const end = Math.min(p.signal + waits, (btcRound(p.slug) ?? Infinity) + 300000);
      if (nextAt >= end) return decline(p, reason + ' · sem prazo para nova consulta');
      retry.nextAt = nextAt;
    }
    if (!queued) queuedCount.set(p.wallet, n + 1);
    p.waitReason = reason;
    observe(p, 'queued', reason);
  }
  // Persist the original signal in the ordinary bounded queue. A sell on any
  // intervening page loads that queue row via keys above, even outside rotation.
  // Do not request quotes, reserve funds or spend metadata retries during a gap.
  for (const [key, p] of picks) {
    if (p.at || !(p.recovered || p.dataRetry || p.previousSettled)) continue;
    const coverage = entryCoverage(recovery, epoch(p.signal));
    if (coverage === 'lost') {
      decline(p, 'Cobertura posterior ainda incompleta');
    } else if (coverage === 'waiting') {
      const n = queuedCount.get(p.wallet) ?? 0;
      if (!waiting.has(key)) {
        if (n >= queueLimit) {
          decline(p, 'Fila de entradas cheia · ' + coverageWait);
          continue;
        }
        queuedCount.set(p.wallet, n + 1);
      }
      p.waitReason = coverageWait;
      observe(p, 'queued', coverageWait);
      deferred.push(p);
      picks.delete(key);
    }
  }
  const wallets = [...new Set([...picks.values()].filter((p) => !p.at).map((p) => p.wallet))];
  const balances = new Map<string, Account>();
  const exposures = await db.pool.query<{
    wallet: string;
    cash: number;
    exposure: number;
    open: number;
  }>(
    `select wallet,($3::numeric+sum(coalesce(pnl,delta)))::float8 cash,
 coalesce(sum(stake+fees)filter(where stage='open'),0)::float8 exposure,
 count(*)filter(where stage='open')::int open from integration.trial_pick_fact
 where user_id=$1 and wallet=any($2::text[]) and stage<>'queue' group by wallet`,
    [uid, wallets, rules.paperCapital],
  );
  for (const row of exposures.rows) balances.set(row.wallet, row);
  const checks = [
    ...new Set([...picks.values()].filter((p) => p.lastSell && !p.exit).map((p) => p.wallet)),
  ].slice(0, 10);
  await Promise.all(
    checks.map(async (wallet) => {
      await confirmTrialExits(wallet, [...picks.values()], now, signal);
    }),
  );
  const tracked = [...picks.values(), ...closedLab.values()];
  const { markets, books, bookTimes, retryFrom, ambiguous, failedMetadata } = await marketData(
    [...new Set(tracked.map((p) => p.token))],
    signal,
    pulse,
  );
  const at = Date.now();
  for (const p of tracked) {
    const m = markets.get(p.token),
      book = books.get(p.token);
    const round = btcRound(p.slug) ?? m?.round;
    const patch = schedulePatch(p, m?.timing ?? { schedule: 'unavailable' }, m?.auditMarket);
    // An existing purchase has a matching signal. Only the recovery transaction
    // can move both categories atomically. New entries are classified here.
    if (p.at && 'category' in patch) delete patch.category;
    if (p.at && 'start' in patch) p.startObserved = at;
    Object.assign(p, patch);
    if (round) {
      p.category = 'Bitcoin · 5 min';
      p.slug = 'btc-updown-5m-' + round / 1000;
      if (p.lab) p.lab.round = round;
    }
    if (!p.at && p.dataRetry?.nextAt) {
      p.dataRetry.retries++;
      delete p.dataRetry.nextAt;
    }
    if (!p.lab) continue;
    observeLots(
      p,
      lots.get(id(p)) ?? [],
      !p.recovered && feed.complete && (!truncated || p.signal >= missingBefore),
    );
    if (!p.at) {
      p.lab.attempts++;
      if (book) p.lab.firstBook ??= bookTimes.get(p.token) ?? at;
    } else if (m) {
      if (!m.closed && book) shadowQuote(p, book, bookTimes.get(p.token) ?? at);
      shadowExit(p, m.closed ? undefined : book, m.payout, at, rules.minExitPrice);
    }
  }
  for (const p of [...picks.values()].sort(
    (a, b) => Number(!!a.recovered) - Number(!!b.recovered) || a.signal - b.signal,
  )) {
    const m = markets.get(p.token),
      book = books.get(p.token);
    if (!p.at && at >= (btcRound(p.slug) ?? Infinity) + 300000) {
      decline(p, 'Rodada de Bitcoin encerrada');
      continue;
    }
    if (!p.at && at - p.signal >= waits) {
      decline(p, 'Prazo encerrado · ' + (p.waitReason ?? 'sem execução'));
      continue;
    }
    if (!p.at && ambiguous.has(p.token)) {
      decline(p, 'Respostas divergentes para a seleção');
      continue;
    }
    if (!p.at && (p.dataRetry || p.previousSettled)) {
      if (
        p.auditMarket?.condition &&
        m?.auditMarket?.condition &&
        p.auditMarket.condition !== m.auditMarket.condition
      ) {
        decline(p, 'Contrato divergente na reconsulta');
        continue;
      }
    }
    if (!m) {
      delete p.exitQuote;
      if (!p.at) {
        missingMarket.set(p, failedMetadata.has(p.token) ? 'failed' : 'unmatched');
        unavailable(p, 'Dados do mercado indisponíveis');
      }
      continue;
    }
    if (p.at) {
      if (m.payout !== undefined) closeTrial(p, at, m.payout);
      else if (!m.closed && book && (p.exit || rules.autoSell999 === 1))
        closeTrial(p, at, undefined, book, p.exit ? rules.minExitPrice : 0.999);
      markTrial(p, m.closed ? undefined : book, at);
      continue;
    }
    if (m.closed) {
      decline(p, 'Mercado encerrado');
      continue;
    }
    if (!book || !m.fee) {
      unavailable(p, !book ? 'Livro de ofertas indisponível' : 'Taxa não confirmada');
      continue;
    }
    const a = balances.get(p.wallet) ?? { cash: rules.paperCapital, exposure: 0, open: 0 };
    balances.set(p.wallet, a);
    delete p.waitReason;
    tryEntry(p, rules, a, book, m.fee, at, (quote) => {
      quote.sequence = quotes.size;
      quotes.set(p, quote);
    });
    const inQueue = waiting.has(id(p)),
      n = queuedCount.get(p.wallet) ?? 0;
    if (p.at) {
      if (inQueue) queuedCount.set(p.wallet, n - 1);
      entryDepth(p, book, bookTimes.get(p.token) ?? at);
      markTrial(p, book, at);
      observe(p, 'entered');
    } else if (p.waitReason === liquidityReason && (inQueue || n < queueLimit)) {
      if (!inQueue) queuedCount.set(p.wallet, n + 1);
      if (p.lab) {
        p.lab.queuedAt ??= at;
        p.lab.lastReason = p.waitReason;
      }
      observe(p, 'queued', p.waitReason);
    } else
      decline(
        p,
        p.waitReason === liquidityReason
          ? fullLiquidity
          : (p.waitReason ?? 'Fora das regras de entrada'),
      );
  }
  if (signal.aborted) return;
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const locked = (await client.query<Session>(selectSession + ' for update of t,c', [uid]))
      .rows[0];
    if (
      !locked ||
      // The feed cursor may be unchanged after a queue fill or exit.
      // Reject the stale cycle even if both workers read the same feed head.
      locked.revision !== session.revision ||
      locked.started !== started ||
      locked.seen !== seen ||
      JSON.stringify(locked.recovery) !== JSON.stringify(session.recovery) ||
      locked.created.getTime() !== created.getTime() ||
      JSON.stringify(locked.rules) !== JSON.stringify(rules)
    ) {
      await client.query('ROLLBACK');
      return;
    }
    if (expired.length)
      await client.query(
        `delete from integration.polymarket_trial_pick where user_id=$1 and stage='queue' and wallet||':'||token=any($2::text[])`,
        [uid, expired],
      );
    if (closedLab.size)
      await client.query(
        `update integration.polymarket_trial_pick p set data=jsonb_set(data,'{lab}',x->'lab'),checked_at=now()
        from jsonb_array_elements($2::jsonb) x where p.user_id=$1 and p.wallet=x->>'wallet' and p.token=x->>'token'
        and p.cycle=coalesce((x->>'cycle')::int,1)
        and p.stage='closed' and p.data?'lab' and not(p.data->'lab'?'officialAt')`,
        [uid, JSON.stringify([...closedLab.values()])],
      );
    if (picks.size || deferred.length)
      await client.query(
        `insert into integration.polymarket_trial_pick as prior (user_id,wallet,token,cycle,data,stage,opened_at,settled_at)
  select $1,x->>'wallet',x->>'token',coalesce((x->>'cycle')::int,1),x,case when x?'settled' then 'closed' when x?'at' then 'open' else 'queue' end,
  to_timestamp((x->>'at')::float8/1000),to_timestamp((x->>'settled')::float8/1000) from jsonb_array_elements($2::jsonb) x
  on conflict(user_id,wallet,token,cycle)do update set data=excluded.data ||
    case when prior.data?'scheduleRequested' then jsonb_build_object('scheduleRequested',prior.data->'scheduleRequested') else '{}'::jsonb end ||
    case when prior.data->>'start' is not null and prior.data->>'start' is distinct from excluded.data->>'start'
      then jsonb_build_object('start',prior.data->'start') else '{}'::jsonb end ||
    case when (prior.data->>'scheduleChecked')::bigint > coalesce((excluded.data->>'scheduleChecked')::bigint,0)
      then jsonb_strip_nulls(jsonb_build_object(
        'category',prior.data->'category','identifiedAt',prior.data->'identifiedAt','previousCategory',prior.data->'previousCategory',
        'auditMarket',prior.data->'auditMarket','scheduleChecked',prior.data->'scheduleChecked',
        'schedule',case when prior.data?'start' or not excluded.data?'start' then prior.data->'schedule' end,
        'startObserved',prior.data->'startObserved')) else '{}'::jsonb end ||
    case when prior.data->>'schedule'='manual' then jsonb_build_object(
      'start',prior.data->'start','schedule','manual','startObserved',prior.data->'startObserved')
      else '{}'::jsonb end,
    stage=excluded.stage,opened_at=excluded.opened_at,settled_at=excluded.settled_at,checked_at=now()
  where prior.stage<>'closed'`,
        [uid, JSON.stringify([...picks.values(), ...deferred])],
      );
    // A replay of the feed must never downgrade an entered or expired signal.
    if (observations.size) {
      const saved = await client.query<{ drops: number }>(
        `with decisions as (insert into integration.polymarket_trial_signal as previous
         (user_id,wallet,token,signal_at,signal_id,stage,detail)
       select $1,x.wallet,x.token,x.signal,x.id,x.stage,x.detail
       from jsonb_to_recordset($2::jsonb)x(wallet text,token text,signal bigint,id text,stage text,detail jsonb)
       on conflict(user_id,wallet,token,signal_id)do update set
         stage=excluded.stage,detail=excluded.detail
       where previous.stage='queued' and excluded.stage<>'repeat' and
         (previous.stage,previous.detail) is distinct from (excluded.stage,excluded.detail)
       returning case when stage='skipped' then detail->>'reason' end as reason)
       select count(*)::int as drops from decisions where reason in
        ('Cobertura posterior ainda incompleta','Prazo encerrado antes da recuperação',$3)`,
        [
          uid,
          JSON.stringify([...observations.values()]),
          'Fila de entradas cheia · ' + coverageWait,
        ],
      );
      recordCoverageDrops(recovery, Date.now(), saved.rows[0]!.drops);
    }
    if (quotes.size || alternativeTokens.size)
      await client.query(
        `insert into integration.trial_capital_market(user_id,token)
      select $1,unnest($2::text[]) on conflict do nothing`,
        [uid, [...new Set([...alternativeTokens, ...[...quotes.keys()].map((p) => p.token)])]],
      );
    // Settle at the first verified observation, including payouts of zero.
    // The slow rotation is only needed for tokens no longer in normal polling.
    const resolved = [...markets].flatMap(([token, m]) =>
      m.payout === undefined || ambiguous.has(token) ? [] : [{ token, payout: m.payout }],
    );
    if (resolved.length)
      await client.query(
        `update integration.trial_capital_market m set checked_at=now(),payout=x.payout,resolved_at=now()
      from jsonb_to_recordset($2::jsonb) x(token text,payout numeric)
      where m.user_id=$1 and m.token=x.token and m.resolved_at is null`,
        [uid, JSON.stringify(resolved)],
      );
    // Invalidate pending comparisons outside this tick's rotation too. Keep
    // this atomic with advancing feed_at so retries cannot hide a gap.
    // Spell out both indexed branches (trial_due and trial_lab_due). Avoid
    // scanning every historical JSON document under the session lock.
    if (gap)
      await client.query(
        `update integration.polymarket_trial_pick
         set data=jsonb_set(data,'{lab,incomplete}','true'::jsonb)
         where user_id=$1 and data?'lab' and (data->>'signal')::bigint < $2
           and (stage in ('queue','open') or (stage='closed' and not(data->'lab'?'officialAt')))
           and not (data->'lab' ?| array['officialAt','followNet','incomplete'])`,
        [uid, missingBefore],
      );
    await client.query(
      'update integration.polymarket_trial set heartbeat=now(),feed_at=greatest(feed_at,$2),missed_windows=missed_windows+$3,feed_recovery=$4::jsonb where user_id=$1',
      [uid, feed.head, gap ? 1 : 0, JSON.stringify(recovery)],
    );
    signal.throwIfAborted();
    await client.query('COMMIT');
    pulse.outcome = truncated
      ? feed.complete
        ? 'cursor'
        : 'both'
      : feed.complete
        ? 'ok'
        : 'pagination';
    return true;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
export function startTrial(db: Database, config: PolymarketTelegramConfig) {
  const ac = new AbortController(),
    cache: Cursor = {};
  // Scoring must not block signal collection, including on slow reads.
  let nextCapture = 0;
  const recovery: { after?: string } = {};
  const probe = systemProbe(ac.signal);
  let collectingSince = 0;
  let cooldownUntil = 0;
  const deferHistory = () =>
    Date.now() < cooldownUntil || prioritizeCollection(probe(), collectingSince, Date.now());
  let pending: Promise<void> | undefined;
  const task = (async () => {
    while (!ac.signal.aborted) {
      let interval = 5000;
      try {
        collectingSince = Date.now();
        await trialTick(db, config, ac.signal, cache, probe);
        if (Date.now() - collectingSince >= 15000) cooldownUntil = Date.now() + 30000;
        collectingSince = 0;
        if (!ac.signal.aborted && !pending && !deferHistory() && Date.now() >= nextCapture) {
          nextCapture = Date.now() + 60000;
          pending = captureTrialGroup(db, config.recipientUserId)
            .catch(() => {
              console.warn('TRIAL_GROUP_RETRY');
            })
            .then(() => {
              if (!ac.signal.aborted && !deferHistory())
                return recoverTrialMarkets(db, config.recipientUserId, recovery, ac.signal, read);
            })
            .catch(() => {
              if (!ac.signal.aborted) console.warn('TRIAL_MARKET_RETRY');
            })
            .then(() => {
              if (!ac.signal.aborted && !deferHistory())
                return resolveCapital(db, config.recipientUserId, ac.signal);
            })
            .catch(() => {
              if (!ac.signal.aborted) console.warn('TRIAL_CAPITAL_RETRY');
            })
            .finally(() => {
              pending = undefined;
            });
        }
      } catch {
        interval = 15000;
        cooldownUntil = Date.now() + 30000;
        if (!ac.signal.aborted) console.warn('POLYMARKET_TRIAL_RETRY');
      } finally {
        collectingSince = 0;
      }
      await delay(interval, undefined, { signal: ac.signal }).catch(() => undefined);
    }
  })();
  return {
    deferHistory,
    async stop() {
      ac.abort();
      await task;
      await pending;
    },
  };
}
