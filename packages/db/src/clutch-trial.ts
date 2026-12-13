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
    matched: rows.rows[0]?.matched ?? 0,
    rows: rows.rows.map(({ data, stage }) => ({
      ...data,
      stage,
      reason: data.reason ?? data.waitReason,
    })),
  };
}
