import { TRIAL_PAIR_LIMIT, type TrialQuery, type TrialReport } from '@stakeframe/shared';
import type { PoolClient } from 'pg';
import { trialFacts } from './trial-lab.js';

// One repeatable-read snapshot. Resolve categories and dates the same way as
// the trial calendar. Bound the set of fact keys before loading any pick JSON.
export async function readTrialPairs(
  client: PoolClient,
  userId: string,
  query: TrialQuery,
  snapshot: Date,
): Promise<Pick<TrialReport, 'latest' | 'matched' | 'pairing'>> {
  const wallet = query.wallet?.toLowerCase();
  const { pairFrom: from, pairTo: to } = query;
  if (!wallet || (from && to && from > to)) return { latest: [] };
  const { rows } = await client.query<{ data: TrialReport['latest'][number] | null }>(
    `with candidates as materialized (
      select x.user_id,x.wallet,x.token,x.cycle,x.category,x.opened_at
      from ${trialFacts}
      where x.user_id=$1 and x.wallet=$2 and x.stage in ('open','closed')
        and ($3::text is null or x.category=$3)
        and ($4::date is null or coalesce(x.event_start::timestamptz,x.opened_at)
             >= ($4::date::timestamp at time zone 'America/Sao_Paulo'))
        and ($5::date is null or coalesce(x.event_start::timestamptz,x.opened_at)
             < (($5::date+1)::timestamp at time zone 'America/Sao_Paulo'))
      limit ($6::int+1)
    ), scope as (select count(*)>$6::int as limited from candidates)
    select null::jsonb as data from scope where limited
    union all
    (select jsonb_strip_nulls(jsonb_build_object(
      'wallet',p.wallet,'token',p.token,'category',c.category,
      'market',p.data->'market','side',p.data->'side','name',p.data->'name',
      'at',p.data->'at','start',p.data->'start','signal',p.data->'signal',
      'stake',p.data->'stake','entryFee',p.data->'entryFee','odd',p.data->'odd',
      'pnl',p.data->'pnl','settled',p.data->'settled',
      'repeatedSignal',exists(
        select 1 from integration.polymarket_trial_pick other
        where other.user_id=p.user_id and other.wallet=p.wallet and other.token=p.token
          and other.cycle<>p.cycle and other.stage in ('open','closed')
          and other.data->>'signal'=p.data->>'signal'
      )
    )) as data
    from candidates c join integration.polymarket_trial_pick p using(user_id,wallet,token,cycle)
    where not (select limited from scope)
    order by c.opened_at desc,c.token,c.cycle)`,
    [userId, wallet, query.category ?? null, from ?? null, to ?? null, TRIAL_PAIR_LIMIT],
  );
  const limited = rows[0]?.data === null;
  return {
    pairing: {
      wallet,
      category: query.category ?? null,
      from: from ?? null,
      to: to ?? null,
      asOf: snapshot.toISOString(),
      limited,
    },
    ...(!limited && { matched: rows.length }),
    latest: limited ? [] : rows.map(({ data }) => data!),
  };
}
