import type { PoolClient } from 'pg';
import {
  trialGroupSchema,
  validationRules,
  type TrialGroup,
  type TrialQuery,
  type TrialValidation,
} from '@stakeframe/shared';
import { brDate, brDay, riskBook, eventKey, byScore, type Observation } from './trial-risk.js';
import { strategies } from './trial-strategies.js';
import { comparable, discipline } from './trial-discipline.js';
import type { Database } from './index.js';

const day = 86400000;
// Resolve only unambiguous links for this account and time window. Unpack each
// JSONB document once instead of decompressing it for every aggregate.
async function trialLinks(client: PoolClient, user: string, start: number, until: number) {
  const { rows } = await client.query<{ token: string; slug: string }>(
    `
   select token,min(coalesce(slug,verified)) slug from (
    select p.token,nullif(regexp_replace(lower(trim(x.slug)),'-more-markets$',''),'') slug,
    case when (x."auditMarket"->>'observed')::bigint < $3::bigint
     then nullif(x."auditMarket"->>'event','') end verified
    from integration.polymarket_trial_pick p cross join lateral jsonb_to_record(p.data) as x(slug text,"auditMarket" jsonb)
    where user_id=$1 and stage in ('open','closed')
    and opened_at>=to_timestamp($2::float8/1000) and opened_at<to_timestamp($3::float8/1000)
   ) known group by token having count(slug)<count(*)
    and min(least(slug,verified))=max(greatest(slug,verified))`,
    [user, start, until],
  );
  return new Map(rows.map((r) => [r.token, r.slug]));
}
function linked(p: Observation, slug: string | undefined) {
  if (!slug) return p;
  const item: Observation = { ...p, slug, inferred: true };
  if (/^btc-updown-5m-[0-9]{10}$/.test(slug)) {
    item.round = Number(slug.slice(-10)) * 1000;
    if (p.category === 'Bitcoin' || p.category === 'Outros mercados')
      item.category = 'Bitcoin · 5 min';
  }
  return item;
}

// The session matrix does not replay a wallet or consume its order book.
// Keep the cursor in execution order and avoid rebuilding the full audit JSON.
export async function scanSpecialtySession(
  client: PoolClient,
  user: string,
  until: number,
  visit: (p: Observation) => void,
) {
  const matched = await trialLinks(client, user, 0, until);
  await client.query(
    `declare trial_specialties no scroll cursor for
 select p.wallet,p.token,floor(extract(epoch from p.opened_at)*1000)::float8 as at,
   case when p.stage='closed' then floor(extract(epoch from p.settled_at)*1000)::float8 end as settled,
   case when p.stage='closed' then x.pnl end as pnl,
   x.name,x.market,x.side,x.slug,x.start,coalesce(x.category,'Sem categoria') category,
   x.stake,x."entryFee",x.fees,x.signal,x.price,x.odd,x."exitQuote",
   case when x.slug ~ '^btc-updown-5m-[0-9]{10}$' then right(x.slug,10)::float8*1000 end as round
 from integration.polymarket_trial_pick p
 cross join lateral jsonb_to_record(p.data) as x(
   name text,market text,side text,slug text,start text,category text,stake float8,
   "entryFee" float8,fees float8,signal float8,price float8,odd float8,pnl float8,"exitQuote" jsonb)
 where p.user_id=$1 and p.stage in ('open','closed') and p.opened_at>=to_timestamp(0)
   and p.opened_at<to_timestamp($2::float8/1000)
 order by p.opened_at,p.wallet,p.token`,
    [user, until],
  );
  for (;;) {
    const { rows } = await client.query<Observation>('fetch forward 750 from trial_specialties');
    for (const p of rows) visit(eventKey(p) ? p : linked(p, matched.get(p.token)));
    if (rows.length < 750) break;
  }
  await client.query('close trial_specialties');
}

// Neither the cursor nor the frozen group stores credentials or Telegram identifiers.
export async function scanTrial(
  client: PoolClient,
  user: string,
  start: number,
  until: number,
  visit: (item: Observation, traded: Observation) => void,
  training = false,
  historical = false,
  auditWallets: string[] = [],
) {
  // Retrospective risk can use a unique match as of the cut. Replay can
  // only use evidence available at the time of each original execution.
  const matched = await trialLinks(client, user, start, until);
  const prior = new Map<string, string>();
  await client.query(
    `declare trial_validation no scroll cursor for
 select jsonb_build_object('wallet',wallet,'token',token,'at',floor(extract(epoch from opened_at)*1000),
 'auditMarket',case when (data#>>'{auditMarket,observed}')::bigint < $3::bigint then data->'auditMarket' end,
 'feeRate',data#>'{fee,rate}','filled',data->'filled',
 'signal',data->'signal','name',data->'name','price',data->'price','odd',data->'odd','stake',data->'stake','entryFee',data->'entryFee',
 'category',coalesce(case when ($4 or $5) and (data->>'identifiedAt')::bigint >= $3::bigint then data->>'previousCategory' end,data->>'category','Sem categoria'),
 'market',data->>'market','side',data->>'side','slug',data->>'slug',
 'start',case when ($4 or $5) and (data->>'startObserved')::bigint >= $3::bigint then null else data->>'start' end,
 'startObserved',data->'startObserved','previousCategory',data->'previousCategory',
 'round',case when data->>'slug' ~ '^btc-updown-5m-[0-9]{10}$' then right(data->>'slug',10)::bigint*1000 end)
 ||case when $4 then '{}'::jsonb else jsonb_build_object(
   'exitQuote',case when not $5 then data->'exitQuote' end,
   'lab',case when data?'lab' then jsonb_build_object('capacity',data#>'{lab,capacity}',
      'snapshot',data#>'{lab,snapshot}','seen',data#>'{lab,seen}','bookAt',data#>'{lab,bookAt}')
 ||case when wallet=any($6::text[]) and jsonb_typeof(data#>'{lab,credits}')='array'
 then jsonb_build_object('credits',case when $5 then
   (select coalesce(jsonb_agg(c),'[]'::jsonb) from jsonb_array_elements(data#>'{lab,credits}') c
    where (c->>'at')::bigint<$3::bigint)
   else data#>'{lab,credits}' end) else '{}'::jsonb end
   end) end
 ||case when stage='closed' and (not ($4 or $5) or settled_at<to_timestamp($3::float8/1000))
 then jsonb_build_object('settled',floor(extract(epoch from settled_at)*1000),'pnl',data->'pnl','fees',data->'fees','received',data->'received')
 when $4 then jsonb_build_object('fees',data->'entryFee')
 when $5 then (select jsonb_build_object(
   'filled',coalesce(sum((credit->>'shares')::float8),0),
   'fees',(data->>'entryFee')::float8 + coalesce(sum((credit->>'fee')::float8),0),
   'received',coalesce(sum((credit->>'gross')::float8),0))
   from jsonb_array_elements(data#>'{lab,credits}') credit where (credit->>'at')::bigint<$3::bigint)
 else jsonb_build_object('fees',data->'fees','received',data->'received') end item
 from integration.polymarket_trial_pick where user_id=$1 and stage in ('open','closed') and opened_at>=to_timestamp($2::float8/1000)
 and opened_at<to_timestamp($3::float8/1000) order by opened_at,wallet,token`,
    [user, start, until, training, historical, auditWallets],
  );
  for (;;) {
    const { rows } = await client.query<{
      item: Observation & { startObserved?: number; previousCategory?: string };
    }>('fetch forward 750 from trial_validation');
    for (const { item: p } of rows) {
      // The historical chart may benefit from a late correction. A strategy
      // replay cannot use that evidence to decide what it would have copied.
      const traded: Observation = p.startObserved || p.previousCategory ? { ...p } : p;
      if (p.startObserved && p.startObserved > p.at) delete traded.start;
      if (p.previousCategory) traded.category = p.previousCategory;
      const slug = eventKey(p);
      if (slug) {
        if (!prior.has(p.token)) prior.set(p.token, slug);
        else if (prior.get(p.token) !== slug) prior.set(p.token, '');
        visit(p, traded);
      } else {
        const observed =
          p.auditMarket && p.auditMarket.observed <= p.at ? p.auditMarket.event : undefined;
        visit(linked(p, matched.get(p.token)), linked(traded, observed ?? prior.get(p.token)));
      }
    }
    if (rows.length < 750) break;
  }
  await client.query('close trial_validation');
}

// A late first start is recorded as late. Never publish a retrospective group
// as if it had existed at midnight. A reset removes the group with its run.
export async function captureTrialGroup(db: Database, user: string) {
  const client = await db.pool.connect();
  try {
    await client.query('begin isolation level repeatable read read only');
    const session = (
      await client.query<{
        created_at: Date;
        session_id: string;
        started: string;
        observed: Date;
        settings: unknown;
        missed_windows: number;
        members: number;
        roster: { wallet: string; groups?: string[] }[];
        roster_id: string;
      }>(
        `
 select t.created_at,t.created_at::text session_id,s->>'startedAt' started,now() observed,s->'settings' settings,missed_windows,jsonb_array_length(t.roster) members,t.roster,md5(t.roster::text) roster_id
 from integration.polymarket_trial t join core.onboarding_state c using(user_id)
 cross join lateral(select c.polymarket_paper_state->'state' s)v
 where t.user_id=$1 and s->>'startedAt' is not null and s#>>'{real,requestedAt}' is null
 and (s#>>'{settings,paperUniverse}')::int>0
 and not exists(select 1 from integration.polymarket_trial_cohort h where h.user_id=t.user_id and h.cutoff=(now() at time zone 'America/Sao_Paulo')::date)`,
        [user],
      )
    ).rows[0];
    if (!session) {
      await client.query('commit');
      return;
    }
    const captured = session.observed.getTime(),
      cut = brDay(captured) * day + 10800000;
    const start = Math.max(session.created_at.getTime(), cut - 7 * day);
    if (start >= cut) {
      await client.query('commit');
      return;
    }
    const rules = validationRules.parse(session.settings);
    const global = riskBook(cut, false, rules.paperCapital);
    type Books = Map<string, typeof global>;
    const byCategory: Books = new Map(),
      byDiscipline: Books = new Map();
    function record(books: Books, key: string, item: Observation) {
      let book = books.get(key);
      if (!book) {
        book = riskBook(cut, false, rules.paperCapital);
        books.set(key, book);
      }
      book.push(item);
    }
    await scanTrial(
      client,
      user,
      start,
      cut,
      (p, traded) => {
        global.push(p);
        // Validation keeps its original buckets. Specialties uses the same evidence
        // and exclusive discipline as replay, with no lookup after the cutoff.
        record(byCategory, p.category, p);
        const { category } = discipline(traded);
        if (comparable(traded, category)) record(byDiscipline, category, traded);
      },
      true,
    );
    // Release the scoring snapshot before the FK check. Each heartbeat changes
    // the parent row, so an insert under that old snapshot could fail forever.
    await client.query('commit');
    const list = global.ranking();
    const choose = (b: typeof list) =>
      b
        .filter((r) => r.score !== null)
        .slice(0, 50)
        .map((r) => r.wallet);
    const lists = (books: Books) =>
      [...books].map(([category, b]) => ({
        category,
        wallets: choose(b.ranking()).slice(0, 20),
      }));
    const snapshot: TrialGroup = {
      version: 1,
      start,
      cut,
      captured,
      gaps: session.missed_windows,
      rules,
      roster: session.members,
      rosterId: session.roster_id,
      origins: session.roster.map((r) => ({ wallet: r.wallet, groups: r.groups ?? [] })),
      selected: choose(list),
      old: list
        .filter((r) => r.legacy !== null)
        .sort(byScore('legacy'))
        .slice(0, 20)
        .map((r) => r.wallet),
      specialists: lists(byCategory),
      specialistsByDiscipline: lists(byDiscipline),
      disciplineVersion: 2,
    };
    // A short, fresh statement locks the matching session only while publishing.
    // Never attach a delayed calculation to a reset, a changed bot or a new day.
    // Use the publication time, not the start of the scan, for forward testing.
    const result = await client.query<{ captured: number; gaps: number }>(
      `with current_run as materialized (
        select t.user_id,t.missed_windows from integration.polymarket_trial t
        join core.onboarding_state c using(user_id)
        cross join lateral(select c.polymarket_paper_state->'state' s)v
        where t.user_id=$1 and t.created_at=$4::timestamptz and md5(t.roster::text)=$5
          and s->>'startedAt'=$6 and s#>>'{real,requestedAt}' is null
          and s->'settings'=$7::jsonb
        for share of t,c
      ), publication as materialized (
        select user_id,missed_windows,clock_timestamp() as published from current_run
      )
      insert into integration.polymarket_trial_cohort(user_id,cutoff,snapshot)
      select user_id,$2::date,$3::jsonb || jsonb_build_object('captured',ceil(extract(epoch from published)*1000)::bigint,'gaps',missed_windows)
      from publication where (published at time zone 'America/Sao_Paulo')::date=$2::date
      on conflict (user_id,cutoff) do nothing
      returning (snapshot->>'captured')::float8 as captured,(snapshot->>'gaps')::int as gaps`,
      [
        user,
        brDate(cut),
        JSON.stringify(snapshot),
        session.session_id,
        session.roster_id,
        session.started,
        JSON.stringify(session.settings),
      ],
    );
    const published = result.rows[0];
    return published ? { ...snapshot, ...published } : undefined;
  } catch (e) {
    await client.query('rollback');
    throw e;
  } finally {
    client.release();
  }
}

export async function readTrialGroup(client: PoolClient, user: string, query: TrialQuery) {
  const dates = (
    await client.query<{ date: string }>(
      'select cutoff::text date from integration.polymarket_trial_cohort where user_id=$1 order by cutoff desc limit 60',
      [user],
    )
  ).rows.map((r) => r.date);
  const raw = query.freeze
    ? (
        await client.query(
          'select snapshot from integration.polymarket_trial_cohort where user_id=$1 and cutoff=$2',
          [user, query.freeze],
        )
      ).rows[0]?.snapshot
    : undefined;
  const group = raw ? trialGroupSchema.parse(raw) : undefined;
  return { dates, group };
}

// The counter is cumulative. For an expired window only report an exact
// difference if the snapshots bracketing its end agree, even in revised mode.
async function windowGaps(
  client: PoolClient,
  user: string,
  group: TrialGroup,
  until: number,
  now: number,
  total: number,
) {
  if (total < group.gaps) return null;
  if (until > now || total === group.gaps) return total - group.gaps;
  const { rows } = await client.query<{ before: number; after: number }>(
    `select coalesce(max(gaps) filter(where captured <= $2),$3)::int as before,
      coalesce(min(gaps) filter(where captured >= $2),$4)::int as after
     from (select (snapshot->>'captured')::bigint captured,(snapshot->>'gaps')::int gaps
       from integration.polymarket_trial_cohort where user_id=$1) snapshots`,
    [user, until, group.gaps, total],
  );
  const point = rows[0]!;
  return point.before === point.after && point.before >= group.gaps
    ? point.before - group.gaps
    : null;
}

export async function readValidation(
  client: PoolClient,
  user: string,
  query: TrialQuery,
  session: {
    created_at: Date;
    snapshot: Date;
    missed_windows: number;
    capital: number;
    roster_id: string;
    feed: number;
    roster: { wallet: string; userName?: string }[];
    settings: unknown;
  },
): Promise<TrialValidation> {
  const now = session.snapshot.getTime();
  const { dates, group } = await readTrialGroup(client, user, query);
  const start = group?.captured ?? Math.max(session.created_at.getTime(), now - 7 * day);
  // PostgreSQL retains microseconds but the JS snapshot is truncated to ms.
  // Include the snapshot millisecond (visible rows only) without admitting a
  // fill exactly at the exclusive end of the fixed study window.
  const until = group ? Math.min(now + 1, start + (query.extend ? 11 : 7) * day) : now + 1;
  const scope = query.category ?? '';
  const caps = query.caps?.split(',').map(Number) ?? [];
  const roster = new Map(session.roster.map((r) => [r.wallet, r.userName || r.wallet]));
  // A fixed study ends at an exclusive instant. Keep later settlements out
  // unless the reader explicitly asks for the revised outcomes.
  const historical = !!group && until <= now && !query.revised;
  const book = riskBook(
    historical ? until - 1 : now,
    true,
    group?.rules.paperCapital ?? session.capital,
  );
  const sim = strategies(
    group?.rules.paperCapital ?? session.capital,
    caps,
    group,
    scope,
    roster,
    !!query.verified,
  );
  const categories = new Set<string>(group?.specialists.map((c) => c.category));
  await scanTrial(
    client,
    user,
    start,
    until,
    (p, traded) => {
      categories.add(p.category);
      categories.add(traded.category);
      if ((!scope || p.category === scope) && (!group || p.signal >= group.captured)) book.push(p);
      if (!scope || traded.category === scope) sim.push(traded);
    },
    false,
    historical,
    group ? [...new Set([...group.selected.slice(0, 20), ...group.old.slice(0, 20)])] : [],
  );
  const queue = (
    await client.query<{ queued: number; oldest: Date | null; scoped: number }>(
      `select count(*)::int queued,min(to_timestamp((data->>'signal')::float8/1000)) oldest,
      count(*)filter(where ($2='' or coalesce(data->>'category','Sem categoria')=$2)
      and (data->>'signal')::bigint >=$3::bigint and (data->>'signal')::bigint <$4::bigint)::int scoped
 from integration.polymarket_trial_pick where user_id=$1 and stage='queue'`,
      [user, scope, group?.captured ?? 0, until],
    )
  ).rows[0]!;
  const health = (
    await client.query<TrialValidation['health'][number]>(
      `select delivery_state state,event_kind kind,count(*)::int count,
 max(trial_window)::float8 latest from integration.polymarket_paper_telegram_delivery
 where user_id=$1 and trial_created=$2 and trial_window>=(extract(epoch from now()-interval '24 hours')*1000)::bigint and event_kind in ('entry','hourly','daily')
 group by delivery_state,event_kind order by latest desc`,
      [user, session.created_at.getTime()],
    )
  ).rows;
  const windows = (
    await client.query<TrialValidation['windows'][number]>(
      `select delivery_state state,event_kind kind,trial_part part,trial_window::float8 at from integration.polymarket_paper_telegram_delivery where user_id=$1 and trial_created=$2 and trial_window is not null and trial_part is not null order by trial_window desc,event_kind,trial_part limit 10`,
      [user, session.created_at.getTime()],
    )
  ).rows;
  const recent = (
    await client.query<{ n: number }>(
      `select count(*)::int n from integration.polymarket_trial_signal where user_id=$1 and signal_at>= $2`,
      [user, now - 300000],
    )
  ).rows[0]!.n;
  const current = validationRules.safeParse(session.settings);
  const drift =
    !!group &&
    (!current.success ||
      JSON.stringify(current.data) !== JSON.stringify(group.rules) ||
      group.roster !== roster.size ||
      group.rosterId !== session.roster_id);
  return {
    start,
    now,
    cut: Math.min(until, now),
    scope,
    categories: [...categories].sort(),
    dates,
    ...(group
      ? {
          group,
          windowGaps: await windowGaps(client, user, group, until, now, session.missed_windows),
        }
      : {}),
    drift,
    queued: queue.queued,
    scopeQueued: queue.scoped,
    queueStake:
      current.success && current.data.stake > 0 ? queue.scoped * current.data.stake : null,
    oldest: queue.oldest?.getTime() ?? null,
    health,
    windows,
    recent,
    feed: session.feed ? session.feed * 1000 : null,
    ...book.finish(),
    ...sim.finish(),
  };
}
