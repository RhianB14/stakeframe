import type { PoolClient } from 'pg';
import type { TrialLab, TrialQuery } from '@stakeframe/shared';
import { trialReplay } from './trial-replay.js';

// Only infer a 5-minute round from the identical side of a contract in
// this tenant. A title or a similar event in another tenant is not evidence.
export const validatedRounds = `left join (
  select token,min(btc_slug) slug from integration.trial_pick_fact
  where user_id=$1 and btc_slug is not null
  group by token having min(btc_slug)=max(btc_slug)
 ) r on p.token=r.token and p.user_id=$1`;
// Resolve cross-wallet evidence on this snapshot, including corrections and
// conflicts. A newly identified round can reclassify an older pick.
export const trialFacts = `(select p.user_id,p.wallet,p.token,p.cycle,p.stage,p.opened_at,p.settled_at,
 p.name,p.at,p.event_start,p.pnl,p.stake,p.fees,p.odd,p.basis,p.delta,p.copy_cost,
 p.delay,p.copied,p.quote_at,p.proceeds,
 case when p.infer_round and r.slug is not null then 'Bitcoin · 5 min' else p.category end category
 from integration.trial_pick_fact p ${validatedRounds} where p.user_id=$1) x`;
export const trialPicks = `(select p.user_id,p.wallet,p.token,p.stage,p.opened_at,p.settled_at,
 coalesce((p.data->>'start')::timestamptz,p.opened_at) as event_at,
 case when r.slug is not null and p.data->>'category' in ('Bitcoin','Outros mercados')
 and coalesce(p.data->>'slug','')='' then p.data||jsonb_build_object('category','Bitcoin · 5 min','slug',r.slug,'inferred',true)
 else p.data end as data from integration.polymarket_trial_pick p ${validatedRounds} where p.user_id=$1) picks`;
function signalSource(recovered: boolean) {
  return `(select p.user_id,p.wallet,p.token,p.stage,p.signal_at,p.signal_id,
 case when r.slug is not null and p.detail->>'category' in ('Bitcoin','Outros mercados')
 then p.detail||'{"category":"Bitcoin · 5 min"}'::jsonb else p.detail end as detail
 from integration.polymarket_trial_signal p ${validatedRounds} where p.user_id=$1 ${recovered ? "and p.detail ? 'recovered'" : ''}) signals`;
}
export const trialSignals = signalSource(false);
export const recoveredSignals = signalSource(true);

export async function readLab(
  client: PoolClient,
  uid: string,
  q: TrialQuery,
  session: { snapshot: Date; created_at: Date; capital: number; missed_windows: number },
): Promise<TrialLab> {
  const calendarStart =
    q.lab === 'day' && q.day ? Date.parse(q.day + 'T00:00:00-03:00') : undefined;
  const until = Math.min(
      session.snapshot.getTime(),
      calendarStart === undefined ? Infinity : calendarStart + 86400000 - 1,
    ),
    from = Math.max(
      session.created_at.getTime(),
      calendarStart ?? (q.lab === 'run' ? 0 : until - (q.lab === 'day' ? 1 : 7) * 86400000),
    );
  const replay = trialReplay(from, until, session.capital, q.compare?.toLowerCase());
  const args = [uid, from, until, q.category ?? null, q.wallet?.toLowerCase() ?? null];
  // Stream compact rows in a repeatable-read transaction. Even a long run
  // cannot send the whole ledger (or full observed trades) to the browser.
  await client.query(
    `declare trial_observations no scroll cursor for
 select (data-'fingerprint'-'exitQuote'-'lab') ||
 jsonb_strip_nulls(jsonb_build_object(
 'lab',(data->'lab')-'leader'-'target'-'follow'-'credits',
 'round',case when data->>'slug' ~ '^btc-updown-5m-[0-9]{10}$' then right(data->>'slug',10)::bigint*1000 end)) as item
 from ${trialPicks}
 where user_id=$1 and stage in ('open','closed')
 and opened_at>=to_timestamp($2::float8/1000) and opened_at<=to_timestamp($3::float8/1000)
 and ($4::text is null or data->>'category'=$4) and ($5::text is null or wallet=$5)
 order by opened_at,wallet,token`,
    args,
  );
  const categories = new Set<string>();
  for (;;) {
    const { rows } = await client.query<{ item: Parameters<typeof replay.push>[0] }>(
      'fetch forward 1000 from trial_observations',
    );
    for (const { item } of rows) {
      replay.push(item);
      categories.add(item.category);
    }
    if (rows.length < 1000) break;
  }
  await client.query('close trial_observations');
  const reasons = await client.query<{
    category: string;
    stage: 'skipped' | 'entered' | 'queued' | 'repeat';
    reason: string;
    count: number;
  }>(
    `
 select detail->>'category' category,stage,case when stage='skipped' then coalesce(detail->>'reason','Sem motivo registrado') else '' end reason,count(*)::int count
 from ${trialSignals} where user_id=$1 and signal_at between $2 and $3 and ($4::text is null or wallet=$4)
 group by 1,2,3`,
    [uid, from, until, args[4]],
  );
  const signals: TrialLab['signals'] = {
    skipped: 0,
    queued: 0,
    entered: 0,
    repeat: 0,
    reasons: [],
  };
  const counts = new Map<string, number>();
  for (const row of reasons.rows) {
    if (row.category) categories.add(row.category);
    if (q.category && q.category !== row.category) continue;
    signals[row.stage] += row.count;
    if (row.reason) counts.set(row.reason, (counts.get(row.reason) ?? 0) + row.count);
  }
  signals.reasons = [...counts]
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 5);
  return {
    ...replay.finish(),
    categories: [...categories].sort(),
    signals,
    gaps: session.missed_windows,
  };
}
