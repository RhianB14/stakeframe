import type { PoolClient } from 'pg';
import type { TrialAudit, TrialReport } from '@stakeframe/shared';

type Health = NonNullable<TrialReport['health']>;
type Batch = NonNullable<Health['batches']>[number];
type Part = Batch['items'][number];

// Check the rendered figures against the indexed ledger timestamps, not
// the timestamps embedded in each pick used by the digest. Keep this read
// in the same snapshot as the digest so later closures cannot change a cut.
export async function checkTrialFigures(
  client: PoolClient,
  user: string,
  from: number,
  end: number,
  entry: boolean,
  figures: Pick<TrialAudit, 'entries' | 'stake' | 'net' | 'fees' | 'cost' | 'closed'>,
) {
  const totals = (
    await client.query<typeof figures>(
      `with picks as (
 select opened_at>=to_timestamp($2::float8/1000) and opened_at<to_timestamp($3::float8/1000) as entered,
 settled_at>=to_timestamp($2::float8/1000) and settled_at<to_timestamp($3::float8/1000) as finished,
 x.stake,x.pnl,x.fees,x."entryFee" fee
 from integration.polymarket_trial_pick
 cross join lateral jsonb_to_record(data) x(stake numeric,pnl numeric,fees numeric,"entryFee" numeric)
 where user_id=$1 and stage<>'queue' and
 ((opened_at>=to_timestamp($2::float8/1000) and opened_at<to_timestamp($3::float8/1000))
 or (not $4 and settled_at>=to_timestamp($2::float8/1000) and settled_at<to_timestamp($3::float8/1000))))
 select count(*)filter(where entered)::int entries,coalesce(sum(stake)filter(where entered),0)::float8 stake,
 count(*)filter(where finished)::int closed,coalesce(sum(pnl)filter(where finished),0)::float8 net,
 coalesce(sum(stake+fee)filter(where finished),0)::float8 cost,
 (coalesce(sum(fee)filter(where entered),0)+coalesce(sum(fees-fee)filter(where finished and not $4),0))::float8 fees
 from picks`,
      [user, from, end, entry],
    )
  ).rows[0]!;
  const labels = {
    entries: 'Entradas',
    stake: 'Valor de entrada',
    fees: 'Taxas',
    closed: 'Encerradas',
    net: 'Líquido',
    cost: 'Custo das encerradas',
  };
  return (Object.keys(labels) as (keyof typeof labels)[])
    .filter(
      (k) =>
        (!entry || k === 'entries' || k === 'stake' || k === 'fees') &&
        Math.abs(totals[k] - figures[k]) > 0.000001,
    )
    .map((k) => labels[k]);
}

export async function trialBatches(client: PoolClient, user: string, start: number, since: number) {
  const { rows } = await client.query<Pick<Batch, 'at' | 'kind' | 'audit'> & Part>(
    `select trial_window::float8 "at",event_kind kind,trial_part part,delivery_state state,
 trial_audit audit,(extract(epoch from trial_reviewed_at)*1000)::float8 reviewed,
 case when delivery_state in ('unconfirmed','failed') then event_key else '' end as key
 from integration.polymarket_paper_telegram_delivery
 where user_id=$1 and trial_created=$2 and trial_window>=$3 and trial_part is not null and event_kind in ('entry','hourly','daily')
 order by trial_window desc,event_kind,trial_part`,
    [user, start, since],
  );
  const groups = new Map<string, Batch>();
  for (const { at, kind, audit, ...part } of rows) {
    const k = kind + at;
    const batch: Batch = groups.get(k) ?? { at, kind, audit, incomplete: false, items: [] };
    batch.items.push(part);
    if (
      part.part !== batch.items.length ||
      batch.audit?.id !== audit?.id ||
      batch.audit?.parts !== audit?.parts
    )
      batch.incomplete = true;
    groups.set(k, batch);
  }
  for (const b of groups.values())
    if (b.audit && b.items.length !== b.audit.parts) b.incomplete = true;
  return [...groups.values()];
}
