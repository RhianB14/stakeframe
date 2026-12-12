import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { type Database, readPolymarketProfile } from '@stakeframe/db';
import {
  paperBookFill,
  paperBookExit,
  polymarketPaperBooksSchema,
  classifyRecommendationMarket,
  type PaperFee,
} from '@stakeframe/shared';
import { sendTrialReports } from './trial-reports.js';
import type { PolymarketTelegramConfig } from './polymarket-telegram.js';

type Rules = {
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
type Trade = {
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
  name: string;
  token: string;
  market: string;
  side: string;
  category: string;
  slug: string;
  signal: number;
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
};
type Book = ReturnType<typeof polymarketPaperBooksSchema.parse>[number];
const waits = 900000;
const id = (p: PickRow) => p.wallet + ':' + p.token;
const epoch = (time: number) => Math.floor(time / 1000);
export function classifyTrial(slug: string, title: string) {
  if (/^btc-updown-5m-\d+$/i.test(slug)) return 'Bitcoin · 5 min';
  if (/\b(btc|bitcoin)\b/i.test(slug + ' ' + title)) return 'Bitcoin';
  return classifyRecommendationMarket({ eventSlug: slug, title }).sportLabel || 'Outros mercados';
}
export function tryEntry(
  p: PickRow,
  r: Rules,
  account: Account,
  book: Book,
  fee: PaperFee,
  now: number,
) {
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
  if (!fill.odd) return;
  const fees = fill.fees ?? 0,
    cost = r.stake + fees;
  if (
    cost > account.cash + 1e-9 ||
    (r.maxOpen > 0 && account.open >= r.maxOpen) ||
    (r.maxExposure > 0 && account.exposure + cost > r.maxExposure + 1e-9)
  )
    return;
  account.cash -= cost;
  account.open++;
  account.exposure += cost;
  Object.assign(p, { at: now, stake: r.stake, odd: fill.odd, fee, fees, entryFee: fees });
}
export function closeTrial(p: PickRow, now: number, payout?: number, book?: Book, limit = 0) {
  if (!p.at || p.settled || !p.odd || !p.stake || !p.fee) return;
  const shares = p.odd * p.stake,
    remaining = shares - (p.filled ?? 0);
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
    if (shares - p.filled > 1e-9) return;
    p.reason = p.exit ? 'Saída do tipster' : 'Venda a 99,9%';
  }
  p.settled = now;
  p.pnl = p.received - p.stake - (p.fees ?? 0);
}
const marketSchema = z.object({
  clobTokenIds: z.string(),
  feesEnabled: z.boolean().nullish(),
  feeSchedule: z
    .object({ rate: z.number().min(0).max(1), exponent: z.number().min(0).max(10) })
    .nullish(),
  closed: z.boolean(),
  gameStartTime: z.string().nullish(),
  resolutionStatus: z.string().nullish(),
  umaResolutionStatus: z.string().nullish(),
  outcomePrices: z.string().nullish(),
});
type Market = {
  closed: boolean;
  fee: PaperFee | undefined;
  payout: number | undefined;
  start?: string;
};
async function read(url: string, signal: AbortSignal, body?: string) {
  const reply = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(5500)]),
    ...(body ? { body, method: 'POST', headers: { 'content-type': 'application/json' } } : {}),
  });
  if (!reply.ok) {
    await reply.body?.cancel();
    throw Error('TRIAL_PUBLIC_DATA_' + reply.status);
  }
  return reply.json();
}
async function marketData(tokens: string[], signal: AbortSignal) {
  const markets = new Map<string, Market>();
  const books = new Map<string, Book>();
  for (let i = 0; i < tokens.length; i += 40) {
    const slice = tokens.slice(i, i + 40);
    const params = new URLSearchParams({ closed: 'any', limit: String(slice.length) });
    for (const token of slice) params.append('clob_token_ids', token);
    const [gamma, levels] = await Promise.allSettled([
      read('https://gamma-api.polymarket.com/markets?' + params, signal),
      read(
        'https://clob.polymarket.com/books',
        signal,
        JSON.stringify(slice.map((token_id) => ({ token_id }))),
      ),
    ]);
    if (levels.status === 'fulfilled' && Array.isArray(levels.value))
      for (const row of levels.value) {
        const result = polymarketPaperBooksSchema.safeParse([row]);
        const book = result.data?.[0];
        if (book && slice.includes(book.asset_id)) books.set(book.asset_id, book);
      }
    if (gamma.status !== 'fulfilled' || !Array.isArray(gamma.value)) continue;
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
        ids.forEach((token, index) => {
          if (slice.includes(token))
            markets.set(token, {
              closed: m.closed,
              fee,
              payout: prices[index],
              ...(m.gameStartTime && Number.isFinite(Date.parse(m.gameStartTime))
                ? { start: new Date(m.gameStartTime).toISOString() }
                : {}),
            });
        });
      } catch {
        continue;
      }
    }
  }
  return { markets, books };
}

async function collect(
  roster: Map<string, Participant>,
  since: number,
  now: number,
  signal: AbortSignal,
) {
  const rows: Trade[] = [];
  let cursor = '',
    complete = false,
    head = 0;
  for (let page = 0; page < 18; page++) {
    const params = new URLSearchParams({
      limit: '250',
      taker_only: 'false',
      start: String(since),
      end: String(epoch(now)),
    });
    if (cursor) params.set('cursor', cursor);
    const result = (await read('https://data-api.polymarket.com/v2/trades?' + params, signal)) as {
      data: Trade[] | null;
      pagination: { next_cursor: string | null };
    };
    const batch = result.data ?? [];
    for (const t of batch) {
      if (!Number.isSafeInteger(t.timestamp) || t.timestamp > epoch(now) + 1) continue;
      head = Math.max(head, t.timestamp);
      if (
        t.timestamp < since ||
        !roster.has(t.proxy_wallet?.toLowerCase()) ||
        !/^\d{1,78}$/.test(t.token_id) ||
        !(t.price > 0 && t.price <= 1) ||
        !['BUY', 'SELL'].includes(t.side)
      )
        continue;
      rows.push(t);
    }
    cursor = result.pagination.next_cursor ?? '';
    if (!cursor || !batch.length || batch.at(-1)!.timestamp < since) {
      complete = true;
      break;
    }
  }
  return { rows: rows.sort((a, b) => a.timestamp - b.timestamp), complete, head };
}
type Session = { started: number; rules: Rules; seen: number; last: number; created: Date };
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
) {
  const uid = config.recipientUserId;
  const selectSession = `select (s#>>'{startedAt}')::bigint::float8 started,s->'settings' rules,
 t.feed_at::float8 seen,t.last_report::float8 last,t.created_at created from integration.polymarket_trial t
 join core.onboarding_state c using(user_id) cross join lateral(select c.polymarket_paper_state->'state' s) v
 where t.user_id=$1 and s->>'startedAt' is not null and s#>>'{real,requestedAt}' is null and (s#>>'{settings,paperUniverse}')::int>0`;
  const session = (await db.pool.query<Session>(selectSession, [uid])).rows[0];
  if (!session) return;
  const { started, rules, seen, created } = session;
  if (!cache.roster || cache.version !== created.getTime()) {
    const roster = (
      await db.pool.query<{ roster: Participant[] }>(
        'select roster from integration.polymarket_trial where user_id=$1',
        [uid],
      )
    ).rows[0]!.roster;
    cache.roster = new Map(roster.map((t) => [t.wallet.toLowerCase(), t]));
    cache.version = created.getTime();
  }
  const roster = cache.roster;
  if (roster.size !== rules.paperUniverse || !(rules.paperCapital > 0)) throw Error('TRIAL_CONFIG');
  const now = Date.now();
  await sendTrialReports(
    db,
    config,
    session.last,
    created.getTime(),
    now,
    rules.telegramChatId,
    rules.paperCapital,
    roster.size,
  );
  const from = Math.max(Math.ceil(started / 1000), seen - 6, epoch(now) - 900);
  if (from > epoch(now)) return;
  const feed = await collect(roster, from, now, signal);
  const picks = new Map<string, PickRow>(),
    sales = new Map<string, number>();
  for (const t of feed.rows) {
    const wallet = t.proxy_wallet.toLowerCase(),
      token = t.token_id;
    const key = wallet + ':' + token;
    if (t.side === 'SELL') {
      sales.set(key, t.timestamp * 1000);
      continue;
    }
    if (
      picks.has(key) ||
      t.timestamp * 1000 < started ||
      1 / t.price > rules.maxOdd + 1e-9 ||
      1 / t.price < rules.minOdd - 1e-9
    )
      continue;
    const slug = t.event_slug ?? '',
      market = t.title ?? slug;
    picks.set(key, {
      wallet,
      token,
      market,
      slug,
      name: roster.get(wallet)!.userName || wallet,
      side: t.outcome ?? '',
      category: classifyTrial(slug, market),
      signal: t.timestamp * 1000,
      price: t.price,
    });
  }
  const keys = [...new Set([...picks.keys(), ...sales.keys()])];
  const existing = (
    await db.pool.query<{ data: PickRow; stage: string }>(
      `with signals as (
 select split_part(k,':',1) w,split_part(k,':',2) t from unnest($2::text[]) k)
 select data,stage from integration.polymarket_trial_pick p join signals on p.wallet=w and p.token=t where user_id=$1
 union all (select data,stage from integration.polymarket_trial_pick where user_id=$1 and stage='open' order by checked_at limit 160)
 union all (select data,stage from integration.polymarket_trial_pick where user_id=$1 and stage='queue' order by checked_at limit 160)`,
      [uid, keys],
    )
  ).rows;
  for (const row of existing) {
    if (row.stage === 'closed') picks.delete(id(row.data));
    else picks.set(id(row.data), row.data);
  }
  const expired: string[] = [];
  for (const [key, p] of picks) {
    const sell = sales.get(key);
    if (!p.at && (now - p.signal >= waits || (sell && sell >= p.signal) || p.signal < started)) {
      expired.push(key);
      picks.delete(key);
      continue;
    }
    if (p.at && sell && sell >= p.at - 999) p.lastSell = sell;
  }
  const wallets = [...new Set([...picks.values()].filter((p) => !p.at).map((p) => p.wallet))];
  const balances = new Map<string, Account>();
  const exposures = await db.pool.query<{
    wallet: string;
    cash: number;
    exposure: number;
    open: number;
  }>(
    `select wallet,($3::numeric+sum(coalesce((data->>'pnl')::numeric,
 coalesce((data->>'received')::numeric,0)-(data->>'stake')::numeric-(data->>'fees')::numeric)))::float8 cash,
 coalesce(sum((data->>'stake')::numeric+(data->>'fees')::numeric)filter(where stage='open'),0)::float8 exposure,
 count(*)filter(where stage='open')::int open from integration.polymarket_trial_pick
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
  const { markets, books } = await marketData(
    [...new Set([...picks.values()].map((p) => p.token))],
    signal,
  );
  const at = Date.now();
  for (const p of [...picks.values()].sort((a, b) => a.signal - b.signal)) {
    const m = markets.get(p.token),
      book = books.get(p.token);
    if (!m) continue;
    if (p.at) {
      if (m.payout !== undefined) closeTrial(p, at, m.payout);
      else if (!m.closed && book && (p.exit || rules.autoSell999 === 1))
        closeTrial(p, at, undefined, book, p.exit ? rules.minExitPrice : 0.999);
      continue;
    }
    if (m.closed || at - p.signal >= waits) {
      expired.push(id(p));
      picks.delete(id(p));
      continue;
    }
    if (!book || !m.fee) continue;
    const a = balances.get(p.wallet) ?? { cash: rules.paperCapital, exposure: 0, open: 0 };
    balances.set(p.wallet, a);
    if (m.start) p.start = m.start;
    tryEntry(p, rules, a, book, m.fee, at);
  }
  if (signal.aborted) return;
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const locked = (await client.query<Session>(selectSession + ' for update of t,c', [uid]))
      .rows[0];
    if (
      !locked ||
      locked.started !== started ||
      locked.seen !== seen ||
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
    if (picks.size)
      await client.query(
        `insert into integration.polymarket_trial_pick (user_id,wallet,token,data,stage,opened_at,settled_at)
  select $1,x->>'wallet',x->>'token',x,case when x?'settled' then 'closed' when x?'at' then 'open' else 'queue' end,
  to_timestamp((x->>'at')::float8/1000),to_timestamp((x->>'settled')::float8/1000) from jsonb_array_elements($2::jsonb) x
  on conflict(user_id,wallet,token)do update set data=excluded.data,stage=excluded.stage,opened_at=excluded.opened_at,settled_at=excluded.settled_at,checked_at=now()
  where integration.polymarket_trial_pick.stage<>'closed'`,
        [uid, JSON.stringify([...picks.values()])],
      );
    const gap = !feed.complete || (seen > 0 && seen < epoch(now) - 900);
    await client.query(
      'update integration.polymarket_trial set heartbeat=now(),feed_at=greatest(feed_at,$2),missed_windows=missed_windows+$3 where user_id=$1',
      [uid, feed.head, gap ? 1 : 0],
    );
    await client.query('COMMIT');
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
  const task = (async () => {
    while (!ac.signal.aborted) {
      let interval = 5000;
      try {
        await trialTick(db, config, ac.signal, cache);
      } catch {
        interval = 15000;
        if (!ac.signal.aborted) console.warn('POLYMARKET_TRIAL_RETRY');
      }
      await delay(interval, undefined, { signal: ac.signal }).catch(() => undefined);
    }
  })();
  return {
    async stop() {
      ac.abort();
      await task;
    },
  };
}
