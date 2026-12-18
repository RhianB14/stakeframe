import type { PoolClient } from 'pg';
import { TRIAL_PAGE_SIZE, type TrialQuery, type TrialScheduleEdit } from '@stakeframe/shared';
import type { OrganizationContext } from './tenant-context.js';
import { trialFacts } from './trial-lab.js';

// Select eligible keys from the narrow, transactionally maintained facts first.
// Only unresolved starts need JSON and their effective date is the entry date.
function scope(user: string, query: TrialQuery) {
  const month = !query.day && query.month;
  const date = query.day ?? (month ? month + '-01' : undefined);
  if (!date) throw new Error('MISSING_SCHEDULE_PERIOD');
  const from = query.category ? trialFacts : 'integration.trial_pick_fact x';
  return {
    args: [
      user,
      query.wallet?.toLowerCase() ?? null,
      query.category ?? null,
      date,
      month ? '1 month' : '1 day',
    ],
    source: `from ${from} join integration.polymarket_trial_pick p using(user_id,wallet,token,cycle)
 where x.user_id=$1 and ($2::text is null or x.wallet=$2) and ($3::text is null or x.category=$3)
 and x.stage in ('open','closed') and x.event_start is null
 and x.opened_at>=($4::date::timestamp at time zone 'America/Sao_Paulo')
 and x.opened_at<(($4::date+$5::interval) at time zone 'America/Sao_Paulo')`,
  };
}

export async function countSchedules(client: PoolClient, user: string, query: TrialQuery) {
  const { source, args } = scope(user, query);
  const { rows } = await client.query<{ state: string | null; n: number }>(
    `select p.data->>'schedule' as state,count(*)::int n ${source} group by 1`,
    args,
  );
  const counts = { flexible: 0, conflict: 0, unavailable: 0 };
  for (const { state, n } of rows)
    if (state === 'flexible' || state === 'conflict' || state === 'unavailable') counts[state] = n;
  return counts;
}

export async function reviewSchedules(client: PoolClient, user: string, query: TrialQuery) {
  const { source, args } = scope(user, query);
  const { rows } = await client.query(
    `with candidates as materialized (
   select x.user_id,x.wallet,x.token,x.cycle,x.category,x.opened_at
   ${source} and coalesce(p.data->>'schedule','pending')=$6
 ), page as (
   select * from candidates order by opened_at desc,wallet,token limit $7 offset $8
 )
 select (select count(*)::int from candidates) as matched,
   coalesce(jsonb_agg(((p.data-'lab'-'exitQuote')||jsonb_build_object('category',page.category))
     order by page.opened_at desc,page.wallet,page.token),'[]'::jsonb) as latest
 from page join integration.polymarket_trial_pick p using(user_id,wallet,token,cycle)`,
    [...args, query.review, TRIAL_PAGE_SIZE, ((query.page ?? 1) - 1) * TRIAL_PAGE_SIZE],
  );
  return { matched: Number(rows[0].matched), latest: rows[0].latest };
}

// A correction is scoped to the original session and a single executed test
// pick. No writes to real positions, account settings or monetary fields.
export async function editTrialSchedule(
  client: PoolClient,
  ctx: OrganizationContext,
  edit: TrialScheduleEdit,
) {
  const refresh = edit.correction === 'refresh';
  const {
    rows: [session],
  } = await client.query(
    `
 select c.polymarket_paper_state#>>'{state,startedAt}' is not null
 and (c.polymarket_paper_state#>>'{state,settings,paperUniverse}')::int>0 as active
 from integration.polymarket_trial t join core.onboarding_state c using(user_id)
 where t.user_id=$1 and c.organization_id=$2
 and date_trunc('milliseconds',t.created_at)=$3::timestamptz
 and c.polymarket_paper_state#>>'{state,real,requestedAt}' is null
 for share of t,c`,
    [ctx.userId, ctx.organizationId, edit.started],
  );
  if (!session) return { result: 'stale' as const };
  if (refresh && !session.active) return { result: 'paused' as const };
  const now = Date.now();
  const patch = refresh
    ? { scheduleRequested: now }
    : {
        start: new Date(edit.correction).toISOString(),
        schedule: 'manual',
        startObserved: now,
        scheduleChecked: now,
      };
  const saved = await client.query(
    `update integration.polymarket_trial_pick set data=data||$5::jsonb
 where user_id=$1 and wallet=$2 and token=$3 and stage in ('open','closed')
 and (data->>'at')::bigint=$4 and data->>'start' is null
 and (not $6 or coalesce((data->>'scheduleRequested')::bigint,0)<=coalesce((data->>'scheduleChecked')::bigint,0))`,
    [ctx.userId, edit.wallet.toLowerCase(), edit.token, edit.at, JSON.stringify(patch), refresh],
  );
  return {
    result: !saved.rowCount
      ? ('stale' as const)
      : refresh
        ? ('queued' as const)
        : ('saved' as const),
  };
}
