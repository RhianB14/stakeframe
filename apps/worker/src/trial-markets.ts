import { fixtureSport, trialTopic, type Database } from '@stakeframe/db';
import {
  classifyRecommendationMarket,
  marketSchedule,
  roundStart,
  scheduleFields,
  type MarketSchedule,
} from '@stakeframe/shared';
import { z } from 'zod';

export type TrialMarket = {
  observed: number;
  event?: string;
  condition?: string;
  other?: string;
};
const tokenId = z.string().regex(/^\d{1,78}$/);
const market = scheduleFields.extend({
  clobTokenIds: z.string(),
  conditionId: z.string().nullish(),
});

export function classifyTrial(slug: string, title: string) {
  if (/^btc-updown-5m-\d+$/i.test(slug)) return 'Bitcoin · 5 min';
  if (/\b(btc|bitcoin)\b/i.test(slug + ' ' + title)) return 'Bitcoin';
  return (
    classifyRecommendationMarket({ eventSlug: slug, title }).sportLabel ||
    trialTopic(slug, title) ||
    'Outros mercados'
  );
}

// A game can have many two-outcome markets. Neither its name nor a shared
// event slug proves that two outcome tokens are complementary.
export function trialMarkets(
  rows: unknown,
  tokens: string[],
  observed: number,
  schedules = new Map<string, MarketSchedule>(),
) {
  const found = new Map<string, TrialMarket>();
  const ambiguous = new Set<string>();
  if (!Array.isArray(rows)) return found;
  for (const raw of rows) {
    const m = market.safeParse(raw).data;
    if (!m) continue;
    let ids: string[];
    try {
      ids = z.array(tokenId).min(2).parse(JSON.parse(m.clobTokenIds));
    } catch {
      continue;
    }
    if (new Set(ids).size !== ids.length) continue;
    const slug = m.events?.length === 1 ? m.events[0]?.slug?.trim().toLowerCase() : '';
    const condition = m.conditionId?.toLowerCase();
    for (const [i, token] of ids.entries()) {
      if (!tokens.includes(token)) continue;
      if (found.has(token)) ambiguous.add(token);
      const meta: TrialMarket = { observed };
      if (slug && /^[a-z0-9][a-z0-9._-]{0,299}$/.test(slug))
        meta.event = slug.replace(/-more-markets$/, '');
      if (ids.length === 2 && condition && /^0x[0-9a-f]{64}$/.test(condition)) {
        meta.condition = condition;
        meta.other = ids[1 - i]!;
      }
      found.set(token, meta);
      schedules.set(token, marketSchedule(m));
    }
  }
  for (const token of ambiguous) {
    found.delete(token);
    schedules.set(token, { schedule: 'conflict' });
  }
  return found;
}

type EvidenceTarget = {
  start?: string;
  schedule?: MarketSchedule['schedule'];
  slug: string;
  market: string;
  category: string;
  auditMarket?: TrialMarket;
};

// Never use a title, another position in the same match, or a settlement date
// as evidence of a start. Existing dates without provenance may be manual.
export function schedulePatch(
  p: EvidenceTarget,
  timing: MarketSchedule | undefined,
  meta: TrialMarket | undefined,
) {
  const slug =
    p.slug
      ?.trim()
      .toLowerCase()
      .replace(/-more-markets$/, '') || p.auditMarket?.event;
  const round = slug ? roundStart(slug) : undefined;
  const conflict =
    (meta?.event && slug && slug !== meta.event) ||
    (p.auditMarket?.event && slug && slug !== p.auditMarket.event) ||
    (round && timing?.start && round !== timing.start) ||
    (p.auditMarket?.condition && meta?.condition && p.auditMarket.condition !== meta.condition) ||
    (p.auditMarket?.event && meta?.event && p.auditMarket.event !== meta.event);
  if (conflict || timing?.schedule === 'conflict')
    return p.start ? {} : { schedule: 'conflict' as const };
  const label = meta?.event || slug;
  const category =
    p.category === 'Outros mercados' && label ? classifyTrial(label, p.market) : undefined;
  const source =
    round && !timing?.start && p.schedule !== 'conflict'
      ? { schedule: 'round' as const, start: round }
      : timing;
  return {
    ...(!p.start && source ? source : {}),
    ...(category && category !== p.category ? { category } : {}),
    ...(meta &&
    (meta.event || meta.condition) &&
    (!p.auditMarket || (!p.auditMarket.event && meta.event))
      ? { auditMarket: meta }
      : {}),
  };
}

export function gammaMarketsUrl(tokens: string[]) {
  const params = new URLSearchParams({ closed: 'any', limit: String(tokens.length) });
  for (const token of tokens) params.append('clob_token_ids', token);
  return 'https://gamma-api.polymarket.com/markets?' + params;
}

// Run outside the execution loop. One small public read per minute, cycling
// past unknown tokens. Attach evidence only, never replace original trades.
export async function recoverTrialMarkets(
  db: Database,
  user: string,
  cursor: { after?: string; sport?: [string, string, number] },
  signal: AbortSignal,
  read: (url: string, signal: AbortSignal) => Promise<unknown>,
) {
  const active = `select t.user_id,t.created_at from integration.polymarket_trial t
  join core.onboarding_state c using(user_id)
  where t.user_id=$1 and c.polymarket_paper_state#>>'{state,startedAt}' is not null
  and c.polymarket_paper_state#>>'{state,real,requestedAt}' is null
  and (c.polymarket_paper_state#>>'{state,settings,paperUniverse}')::int>0`;
  // Read a bounded set of distinct tokens. Keep retry timestamps separate
  // from checked_at, which controls the rotation of open positions.
  // Decompress each pick once and keep only keys for the rotation. Load
  // full entry metadata for the selected tokens, never for the whole account.
  type Target = {
    cycle: number;
    token: string;
    wallet: string;
    session: string;
    data: EvidenceTarget & { signal: number; scheduleRequested?: number };
    requested: boolean;
  };
  const { rows } = await db.pool.query<Target>(
    `with active as (${active}), candidates as materialized (
      select p.user_id,p.wallet,p.token,p.cycle,a.created_at::text as session,req.requested
      from integration.polymarket_trial_pick p join active a using(user_id)
      cross join lateral jsonb_to_record(p.data)
        x(start text,slug text,schedule text,"auditMarket" jsonb,"scheduleChecked" bigint,"scheduleRequested" bigint)
      cross join lateral (select coalesce(x."scheduleRequested",0)>coalesce(x."scheduleChecked",0)
        and x.start is null as requested) req
      where p.stage in ('open','closed') and (req.requested or (p.token>$2
        and ((nullif(x.start,'') is null and x.schedule is distinct from 'flexible')
          or (p.stage='closed' and nullif(trim(x.slug),'') is null and x."auditMarket"->>'event' is null))
        and coalesce(x."scheduleChecked",0) < extract(epoch from now())*1000
          - case when x.schedule='unavailable' then 900000 else 21600000 end))
    ), batch as (
      select token from candidates group by token order by bool_or(requested) desc,token limit 24
    )
    select p.token,p.wallet,p.cycle,c.session,c.requested,p.data-'lab'-'exitQuote' as data
    from batch join candidates c using(token)
    join integration.polymarket_trial_pick p using(user_id,wallet,token,cycle)
    order by p.token,p.wallet`,
    [user, cursor.after ?? ''],
  );
  if (signal.aborted) return;
  // A fixture can already have a start. Repair its sport from the dated
  // league code locally, without adding contracts to the public request.
  const sports = await db.pool.query<Target>(
    `with active as (${active}), batch as (
      select f.user_id,f.wallet,f.token,f.cycle,a.created_at::text as session
      from integration.trial_pick_fact f join active a using(user_id)
      where f.stage in ('open','closed') and f.event_start is not null
        and f.category='Outros mercados' and (f.wallet,f.token,f.cycle)>($2,$3,$4)
      order by f.wallet,f.token,f.cycle limit 120
    )
    select b.wallet,b.token,b.cycle,b.session,p.data-'lab'-'exitQuote' as data
    from batch b join integration.polymarket_trial_pick p using(user_id,wallet,token,cycle)
    order by b.wallet,b.token,b.cycle`,
    [user, ...(cursor.sport ?? ['', '', 0])],
  );
  const last = sports.rows.at(-1);
  if (last && sports.rows.length === 120) cursor.sport = [last.wallet, last.token, last.cycle];
  else delete cursor.sport;
  const sportRows = sports.rows.filter(
    ({ data }) =>
      data.start &&
      data.slug &&
      fixtureSport(data.slug) &&
      (!data.auditMarket?.event ||
        data.auditMarket.event === data.slug.replace(/-more-markets$/, '')),
  );
  const tokens = [...new Set(rows.map((r) => r.token))];
  const tail = rows.filter((r) => !r.requested).at(-1);
  if (tail) cursor.after = tail.token;
  else if (!rows.length) delete cursor.after;
  if (signal.aborted || (!rows.length && !sportRows.length)) return;
  let response: unknown;
  try {
    response = tokens.length ? await read(gammaMarketsUrl(tokens), signal) : [];
  } catch {
    // Keep the failed read distinct from a market with no announced time.
    response = undefined;
  }
  if (signal.aborted) return;
  const observed = Date.now();
  const schedules = new Map<string, MarketSchedule>();
  const evidence = trialMarkets(response, tokens, observed, schedules);
  const session = rows[0]?.session ?? sportRows[0]!.session;
  const changes = [...rows, ...sportRows]
    .filter((r) => r.session === session)
    .map(({ token, wallet, cycle, data }) => {
      const local = data.start && data.slug ? fixtureSport(data.slug) : undefined;
      const patch =
        local &&
        data.category === 'Outros mercados' &&
        (!data.auditMarket?.event ||
          data.auditMarket.event === data.slug.replace(/-more-markets$/, ''))
          ? { category: local }
          : schedulePatch(
              data,
              schedules.get(token) ?? { schedule: 'unavailable' },
              evidence.get(token),
            );
      return {
        wallet,
        token,
        cycle,
        signal: String(data.signal),
        slug: data.slug,
        category: data.category,
        start: data.start,
        audit: data.auditMarket,
        requested: data.scheduleRequested,
        patch: {
          ...patch,
          scheduleChecked: observed,
          ...('start' in patch ? { startObserved: observed } : {}),
          ...('category' in patch
            ? { previousCategory: data.category, identifiedAt: observed }
            : {}),
        },
      };
    });
  // Compare the fields we observed before applying a patch to the current
  // row. A manual correction, another run or an account switch wins the race.
  await db.pool.query(
    `with changed as (
      update integration.polymarket_trial_pick p set data=p.data||x.patch
      from (${active}) a, jsonb_to_recordset($2::jsonb)
      x(wallet text,token text,cycle int,signal text,slug text,category text,start text,audit jsonb,patch jsonb,requested bigint)
      where p.user_id=a.user_id and a.created_at=$3::timestamptz
        and p.token=x.token and p.wallet=x.wallet and p.cycle=x.cycle and p.stage in ('open','closed')
        and p.data->>'signal'=x.signal and p.data->>'start' is not distinct from x.start
        and p.data->>'category' is not distinct from x.category
        and p.data->>'slug' is not distinct from x.slug
        and p.data->'auditMarket' is not distinct from x.audit
        and (p.data->>'scheduleRequested')::bigint is not distinct from x.requested
      returning p.user_id,p.wallet,p.token,p.data,x.category as previous
    )
    update integration.polymarket_trial_signal s set detail=jsonb_set(s.detail,'{category}',c.data->'category')
    from changed c where s.user_id=c.user_id and s.wallet=c.wallet and s.token=c.token
      and s.stage='entered' and s.signal_at=(c.data->>'signal')::bigint
      and (not c.data?'signalId' or s.signal_id=c.data->>'signalId')
      and s.detail->>'category'=c.previous and c.previous<>c.data->>'category'`,
    [user, JSON.stringify(changes), session],
  );
  if (!Array.isArray(response)) throw new Error('TRIAL_MARKET_UNAVAILABLE');
}
