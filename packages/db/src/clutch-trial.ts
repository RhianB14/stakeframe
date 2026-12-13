import type { PoolClient } from 'pg';
import type { ClutchBatch, ClutchReport, ClutchSession, TrialQuery } from '@stakeframe/shared';
import type { OrganizationContext } from './tenant-context.js';

export async function ingestClutch(
  client: PoolClient,
  ctx: OrganizationContext,
  batch: ClutchBatch,
) {
  const inactive = { accepted: false, needsWallets: false };
  const now = Date.now();
  if (batch.sampled > now + 5000 || batch.sampled < now - 120000) return inactive;
  const run = (
    await client.query<{ clutch: ClutchSession | null; capital: number }>(
      `
 select t.clutch,(s#>>'{settings,paperCapital}')::float8 capital
 from integration.polymarket_trial t join core.onboarding_state c using(user_id)
 cross join lateral (select c.polymarket_paper_state->'state' s) v
 where t.user_id=$1 and c.organization_id=$2 and s->>'startedAt' is not null
 and s#>>'{real,requestedAt}' is null and (s#>>'{settings,paperUniverse}')::int>0
 for update of t,c`,
      [ctx.userId, ctx.organizationId],
    )
  ).rows[0];
  if (!run || !(run.capital > 0)) return inactive;
  let state = run.clutch;
  if (!state) {
    if (!batch.wallets?.length) return { accepted: false, needsWallets: true };
    if (new Set(batch.wallets).size !== batch.wallets.length) return inactive;
    state = {
      since: now,
      wallets: batch.wallets,
      inbox: [],
      sampled: batch.sampled,
      cycle: 0,
      head: 0,
      gaps: 0,
      recentIds: [],
    };
  }
  // A gap stops fresh entries in all arms. Resume prospectively, without backfilling the outage.
  if (now - state.sampled >= 120000 && batch.sampled > state.sampled) {
    state.resumedAt = now;
    state.gaps++;
  }
  // Freeze membership on the first heartbeat. Never backfill past signals as live entries.
  for (const a of batch.alerts) {
    if (
      a.sent < (state.resumedAt ?? state.since) ||
      a.sent > now ||
      a.sent < now - 900000 ||
      state.recentIds.includes(a.id)
    )
      continue;
    if (state.inbox.length >= 128) return inactive;
    state.inbox.push(a);
    state.recentIds.push(a.id);
  }
  state.recentIds = state.recentIds.slice(-512);
  state.sampled = Math.max(state.sampled, batch.sampled);
  await client.query('update integration.polymarket_trial set clutch=$2 where user_id=$1', [
    ctx.userId,
    JSON.stringify(state),
  ]);
  return { accepted: true, needsWallets: false };
}

export async function clutchReport(
  client: PoolClient,
  uid: string,
  org: string,
  q: TrialQuery,
): Promise<ClutchReport | undefined> {
  const run = (
    await client.query<{ clutch: ClutchSession; capital: number }>(
      `select t.clutch,
 (c.polymarket_paper_state#>>'{state,settings,paperCapital}')::float8 capital
 from integration.polymarket_trial t join core.onboarding_state c using(user_id)
 where t.user_id=$1 and c.organization_id=$2 and t.clutch is not null`,
      [uid, org],
    )
  ).rows[0];
  if (!run) return;
  const { since, cycle, sampled, gaps, wallets } = run.clutch;
  const totals = await client.query(
    `select k.strategy,
 count(*)filter(where stage='open')::int open,count(*)filter(where stage='closed')::int closed,
 count(*)filter(where stage='skipped')::int skipped,count(*)filter(where stage='queue')::int queued,
 count(*)filter(where (data->>'pnl')::numeric>0)::int wins,
 coalesce(sum((data->>'pnl')::numeric),0)::float8 net,
 coalesce(sum((data->>'fees')::numeric),0)::float8 fees,
 coalesce(sum((data->>'stake')::numeric+(data->>'entryFee')::numeric)filter(where stage='closed'),0)::float8 cost,
 ($2::numeric+coalesce(sum(coalesce((data->>'received')::numeric,0)-(data->>'stake')::numeric-(data->>'fees')::numeric)
 filter(where stage in ('closed','open')),0))::float8 cash
 from unnest(array['ai','smart','both']) k(strategy)
 left join integration.polymarket_trial_clutch p on p.user_id=$1 and p.strategy=k.strategy group by k.strategy`,
    [uid, run.capital],
  );
  // Compare realised copies only on a common token with equal stake and
  // exit rule. Score the original alert price on explicit binary payouts.
  const paired = await client.query(
    `
    with t as (
      select token,strategy,data->>'reason' reason,(data->>'stake')::numeric stake,(data->>'pnl')::numeric net
      from integration.polymarket_trial_clutch where user_id=$1 and stage='closed' and token<>'' and data?'pnl'
    ), matches as (
      select token,max(net)filter(where strategy='ai') ai,max(net)filter(where strategy='smart') smart,
        max(net)filter(where strategy='both') as "both" from t
      group by token having count(distinct strategy)=3 and count(distinct stake)=1 and count(distinct reason)=1 and count(reason)=3
    )
    select count(*)::int paired,coalesce(sum(ai),0)::float8 ai,coalesce(sum(smart),0)::float8 smart,coalesce(sum("both"),0)::float8 as "both" from matches`,
    [uid],
  );
  const scores = await client.query<{
    n: number;
    forecast: number;
    observed: number;
    brier: number;
    market: number;
    execution: number;
  }>(
    `
    with s as (
      select (data->>'probability')::float8 prob,(data->>'price')::float8 ref,1/nullif((data->>'odd')::float8,0) exec_price,
      coalesce((data->>'payout')::float8,case when data->>'reason'='Resultado oficial' and coalesce((data->>'filled')::numeric,0)=0
        then (data->>'received')::float8/nullif((data->>'stake')::float8*(data->>'odd')::float8,0) end) y
      from integration.polymarket_trial_clutch where user_id=$1 and stage='closed' and strategy='ai'
    )
    select count(*)::int n,avg(prob) forecast,avg(y) observed,sum(power(prob-y,2)) brier,sum(power(ref-y,2)) market,sum(power(exec_price-y,2)) execution
    from s where y in (0,1) and prob between 0 and 1 and ref between 0 and 1 and exec_price between 0 and 1
    group by least(4,floor(prob*5)) order by 2`,
    [uid],
  );
  const forecasts = scores.rows.reduce((n, r) => n + r.n, 0);
  const mean = (key: 'brier' | 'market' | 'execution') =>
    forecasts ? scores.rows.reduce((n, r) => n + r[key], 0) / forecasts : null;
  const comparison = {
    ...paired.rows[0],
    forecasts,
    brier: mean('brier'),
    market: mean('market'),
    execution: mean('execution'),
    bins: scores.rows.map(({ n, forecast, observed }) => ({ n, forecast, observed })),
  };
  const rows = await client.query(
    `select data,stage,count(*) over()::int matched from integration.polymarket_trial_clutch
 where user_id=$1 and ($2='all' or strategy=$2) and ($3::text is null or stage=$3)
 order by signal_at desc,strategy,signal_id limit 20 offset $4`,
    [uid, q.clutch, q.stage ?? null, ((q.page ?? 1) - 1) * 20],
  );
  return {
    since,
    cycle,
    sampled,
    gaps,
    wallets: wallets.length,
    totals: totals.rows,
    comparison,
    matched: rows.rows[0]?.matched ?? 0,
    rows: rows.rows.map(({ data, stage }) => ({
      ...data,
      stage,
      reason: data.reason ?? data.waitReason,
    })),
  };
}
