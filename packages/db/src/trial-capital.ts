import {
  cashDecline,
  capitalStakes,
  type CapitalQuote,
  type CapitalReport,
} from '@stakeframe/shared';
import type { PoolClient } from 'pg';

type Detail = NonNullable<CapitalReport['detail']>;
type Scenario = Detail['scenarios'][number];
type Action = {
  token: string;
  at: number;
  quote: CapitalQuote | null;
  payout: number | null;
  declined: boolean;
};
type Position = { shares: number; cost: number; declined: boolean };

export function capitalReplay(initial: number) {
  const scenarios = [...capitalStakes, 5].map((stake, i) => {
    const stats: Scenario = {
      stake,
      unlimited: i === capitalStakes.length,
      open: 0,
      closed: 0,
      cost: 0,
      net: 0,
      fees: 0,
      locked: 0,
      missing: 0,
      limits: 0,
      insufficient: 0,
      duplicates: 0,
      fromDeclines: 0,
      declinedClosed: 0,
      declinedNet: 0,
      peakFunding: 0,
    };
    return { stats, positions: new Map<string, Position>() };
  });
  let first: number | null = null,
    observations = 0;
  return {
    apply(
      { token, quote: q, payout, at, declined }: Action,
      onAccepted?: (scenario: Scenario, fill: CapitalQuote['fills'][number]) => void,
    ) {
      if (q) {
        first ??= at;
        observations++;
      }
      for (const { stats: s, positions } of scenarios) {
        const pos = positions.get(token);
        if (!q) {
          if (pos && payout !== null) {
            const net = pos.shares * payout - pos.cost;
            s.net += net;
            s.cost += pos.cost;
            s.closed++;
            s.open--;
            if (pos.declined) {
              s.declinedClosed++;
              s.declinedNet += net;
            }
            positions.delete(token);
            s.locked = positions.size ? s.locked - pos.cost : 0;
          }
          continue;
        }
        // Each scenario holds to resolution. Another signal cannot buy the
        // same outcome twice, even if the main trial has closed its position.
        if (pos) {
          s.duplicates++;
          continue;
        }
        const f = q.fills.find((v) => v.stake === s.stake);
        if (!f) {
          s.missing++;
          continue;
        }
        const cost = f.stake + f.fees;
        if (
          (q.maxOpen > 0 && s.open >= q.maxOpen) ||
          (q.maxExposure > 0 && s.locked + cost > q.maxExposure + 1e-9)
        ) {
          s.limits++;
          continue;
        }
        if (!s.unlimited && initial + s.net - s.locked + 1e-9 < cost) {
          s.insufficient++;
          continue;
        }
        positions.set(token, { shares: f.stake * f.odd, cost, declined });
        onAccepted?.(s, f);
        s.open++;
        s.locked += cost;
        s.fees += f.fees;
        if (declined) s.fromDeclines++;
        s.peakFunding = Math.max(s.peakFunding, s.locked - s.net);
      }
    },
    report: () => ({ first, observations, scenarios: scenarios.map((x) => x.stats) }),
  };
}

type Session = {
  snapshot: Date;
  capital: number;
  settings: unknown;
  roster: { wallet: string; userName?: string }[];
};
export async function readCapital(
  client: PoolClient,
  uid: string,
  session: Session,
  wallet: string | null,
  page: number,
): Promise<CapitalReport> {
  const { capital: initial, roster } = session;
  const asOf = session.snapshot.getTime(),
    since = asOf - 86400000;
  const stake = Number((session.settings as { stake?: number } | null)?.stake ?? 0);
  const report: CapitalReport = { asOf, initial, stake, accounts: [] };
  const names = new Map(
    roster.filter((r) => r.wallet).map((r) => [r.wallet.toLowerCase(), r.userName]),
  );
  if (wallet && !names.has(wallet)) return report;
  type Row = CapitalReport['accounts'][number];
  const { rows } = await client.query<Row>(
    `with balances as (
      select wallet,sum(delta)::float8 as change,coalesce(sum(pnl)filter(where stage='closed'),0)::float8 as net,
      count(*)filter(where stage='open')::int as open,
      coalesce(-sum(delta)filter(where stage='open'),0)::float8 as committed
      from integration.trial_pick_fact where user_id=$1 and stage<>'queue' and ($2::text is null or wallet=$2)
      group by wallet
    ), misses as (
      select wallet,count(*)::int as missed, count(distinct token)::int as distinct_tokens,
      count(*)filter(where detail?'capital')::int as documented,
      count(*)filter(where detail#>>'{capital,otherLimit}'='false')::int as eligible
      from integration.polymarket_trial_signal
      where user_id=$1 and stage='skipped' and signal_at>$3 and signal_at<=$4 and detail->>'reason'=$5
        and ($2::text is null or wallet=$2) group by wallet
    )
    select wallet,($6::float8+coalesce(change,0)) as cash,coalesce(committed,0) as committed,
      coalesce(net,0) as net,coalesce(open,0) as open,coalesce(missed,0) as missed,
      coalesce(distinct_tokens,0) as "unique",coalesce(documented,0) as documented,coalesce(eligible,0) as eligible
    from balances full join misses using(wallet)`,
    [uid, wallet, since, asOf, cashDecline, initial],
  );
  const balances = new Map(rows.map((r) => [r.wallet, r]));
  for (const [key, name] of names) {
    if (wallet && key !== wallet) continue;
    report.accounts.push({
      ...(balances.get(key) ?? {
        cash: initial,
        committed: 0,
        net: 0,
        open: 0,
        missed: 0,
        unique: 0,
        documented: 0,
        eligible: 0,
      }),
      wallet: key,
      name: name || key,
    });
  }
  if (!wallet) return report;
  const args = [uid, wallet, since, asOf, cashDecline];
  const declined = await client.query<Detail['declined'][number]>(
    `select signal_at::float8 as at, coalesce(detail->>'market','—') as market,coalesce(detail->>'side','') as side,
      coalesce(detail->>'category','') as category,detail->'capital' as quote
    from integration.polymarket_trial_signal where user_id=$1 and wallet=$2 and signal_at>$3 and signal_at<=$4
    and stage='skipped' and detail->>'reason'=$5 order by signal_at desc,token,signal_id limit 10 offset $6`,
    [...args, (page - 1) * 10],
  );
  // Cash is released only when a payout became known. Sort decisions in
  // worker order, not signal time: queued entries can be accepted much later.
  await client.query(
    `declare trial_capital_events no scroll cursor for
    with quotes as materialized (
      select s.token,s.detail->'capital' as quote,s.signal_id,s.detail->>'reason'=$3 as declined,
        (s.detail#>>'{capital,at}')::bigint as at,m.resolved_at,m.payout
      from integration.polymarket_trial_signal s join integration.trial_capital_market m using(user_id,token)
      where s.user_id=$1 and s.wallet=$2 and s.detail?'capital' and s.stage in ('entered','skipped')
    ), events as (
      select token,at,quote,declined,null::numeric payout,(quote->>'sequence')::int as seq,signal_id
        from quotes where at<=$4 and (resolved_at is null or at<extract(epoch from resolved_at)*1000)
      union all
      select distinct token,ceil(extract(epoch from resolved_at)*1000)::bigint,null::jsonb,false,payout,-1,''
        from quotes where resolved_at is not null and extract(epoch from resolved_at)*1000<=$4
    )
    select token,at::float8,quote,coalesce(declined,false) as declined,payout::float8 from events
    order by events.at,seq,signal_id,token`,
    [uid, wallet, cashDecline, asOf],
  );
  const replay = capitalReplay(initial);
  for (;;) {
    const batch = await client.query<Action>('fetch forward 500 from trial_capital_events');
    for (const event of batch.rows) replay.apply(event);
    if (batch.rows.length < 500) break;
  }
  await client.query('close trial_capital_events');
  report.detail = {
    wallet,
    ...replay.report(),
    declined: declined.rows.map((r) => ({ ...r, quote: r.quote ?? undefined })),
  };
  return report;
}
