import type { PoolClient } from 'pg';
import {
  capitalStakes,
  cashDecline,
  oddsDecline,
  expiredLiquidity,
  fullLiquidity,
  type CapitalQuote,
  type AlternativeFill,
  type EfficiencyReport,
} from '@stakeframe/shared';
import { capitalReplay, type readCapital } from './trial-capital.js';
import { trialFacts, validatedRounds } from './trial-lab.js';

type Performance = EfficiencyReport['firstEntries'];
type Reason = EfficiencyReport['discarded'][number]['cause'];
type Session = Parameters<typeof readCapital>[2];
type Row = {
  wallet: string;
  token: string;
  category: string;
  quote: CapitalQuote | null;
  alternative: AlternativeFill | null;
  reason: string | null;
  at: number;
  payout: number | null;
  release: boolean;
};
const blank = (): Performance => ({ open: 0, closed: 0, fees: 0, cost: 0, net: 0, locked: 0 });
function opportunity(cause: Reason) {
  return { ...blank(), cause, signals: 0, unique: 0, documented: 0, otherLimit: 0 };
}
function add(
  p: Performance,
  f: { stake: number; fees: number; odd: number },
  payout: number | null,
) {
  const cost = f.stake + f.fees;
  p.fees += f.fees;
  if (payout === null) {
    p.open++;
    p.locked += cost;
  } else {
    p.closed++;
    p.cost += cost;
    p.net += f.stake * f.odd * payout - cost;
  }
}

export async function readEfficiency(
  client: PoolClient,
  uid: string,
  session: Session,
  wallet: string | null,
  category: string | null,
): Promise<EfficiencyReport> {
  const asOf = session.snapshot.getTime(),
    since = asOf - 86400000,
    initial = session.capital;
  const names = new Map(
    session.roster.map((r) => [r.wallet.toLowerCase(), r.userName || r.wallet]),
  );
  const report: EfficiencyReport = {
    asOf,
    since,
    initial,
    first: null,
    observations: 0,
    categories: [],
    scenarios: [...capitalStakes, 5].map((stake, i) => ({
      ...blank(),
      stake,
      unlimited: i === capitalStakes.length,
      unpriced: 0,
    })),
    paired: [2.5, 5].map((stake) => ({ ...blank(), stake })),
    discarded: [opportunity('cash'), opportunity('liquidity'), opportunity('odds')],
    firstEntries: blank(),
    reentries: blank(),
    profiles: [],
  };
  if (wallet && !names.has(wallet)) return report;
  const categories = new Set<string>();
  const args = [uid, wallet, since, asOf];
  // Main trial results are grouped by purchase time, including early exits.
  const actual = await client.query<Performance & { category: string; again: boolean }>(
    `
  select coalesce(x.category,'Sem categoria') as category,cycle>1 as again,
  count(*)filter(where stage='open')::int as open,count(*)filter(where stage='closed')::int as closed,
  coalesce(sum(basis)filter(where stage='closed'),0)::float8 as cost,
  coalesce(sum(basis)filter(where stage='open'),0)::float8 as locked,
  coalesce(sum(fees),0)::float8 as fees,coalesce(sum(pnl)filter(where stage='closed'),0)::float8 as net
  from ${trialFacts} where ($2::text is null or wallet=$2) and x.at>$3 and x.at<=$4 and stage<>'queue'
  group by 1,2`,
    args,
  );
  for (const a of actual.rows) {
    categories.add(a.category);
    if (category && category !== a.category) continue;
    const row = a.again ? report.reentries : report.firstEntries;
    for (const k of Object.keys(row) as (keyof Performance)[]) row[k] += a[k];
  }
  // A signal can have both a decline and an executable capital quote. Read
  // it once. Resolve at the observation time, never at the event's scheduled time.
  await client.query(
    `declare trial_efficiency no scroll cursor for
 with observed as materialized (
   select p.wallet,p.token,p.signal_id,
    case when r.slug is not null and p.detail->>'category' in ('Bitcoin','Outros mercados')
      then 'Bitcoin · 5 min' else coalesce(p.detail->>'category','Sem categoria') end category,
    p.detail->>'reason' reason,p.detail->'capital' quote,p.detail->'alternative' alternative,
    coalesce((p.detail#>>'{capital,at}')::bigint,(p.detail#>>'{alternative,at}')::bigint,p.signal_at) at_ms,
    (p.detail#>>'{capital,sequence}')::int seq,
    case when m.resolved_at<=to_timestamp($4::float8/1000) then ceil(extract(epoch from m.resolved_at)*1000)::bigint end released,
    case when m.resolved_at<=to_timestamp($4::float8/1000) then m.payout::float8 end payout
   from integration.polymarket_trial_signal p ${validatedRounds}
   left join integration.trial_capital_market m on m.user_id=p.user_id and m.token=p.token
   where p.user_id=$1 and ($2::text is null or p.wallet=$2)
   and p.signal_at>$3 and p.signal_at<=$4::bigint
   and ((p.stage='skipped' and p.detail->>'reason'=any($5::text[]))
     or (p.stage in ('entered','skipped') and p.detail?'capital'))
 ), events as (
   select wallet,token,category,signal_id,at_ms,seq,quote,alternative,reason,payout,false as release
   from observed where at_ms<=$4::bigint and (released is null or at_ms<released)
   union all
   select distinct wallet,token,'','',released,-1,null::jsonb,null::jsonb,null::text,payout,true
   from observed where released is not null and quote is not null
 )
 select wallet,token,category,at_ms::float8 as at,quote,alternative,reason,payout,release from events
 order by wallet,at_ms,seq,signal_id,token`,
    [...args, [cashDecline, oddsDecline, expiredLiquidity, fullLiquidity]],
  );
  let current = '',
    replay = capitalReplay(initial);
  const unique = new Set<string>(),
    priced = new Set<string>();
  const profiles = new Map<Reason, EfficiencyReport['profiles'][number]>();
  for (;;) {
    const batch = await client.query<Row>('fetch forward 500 from trial_efficiency');
    for (const r of batch.rows) {
      const name = names.get(r.wallet);
      if (!name) continue;
      if (current !== r.wallet) {
        current = r.wallet;
        replay = capitalReplay(initial);
        unique.clear();
        priced.clear();
        profiles.clear();
      }
      if (r.release) {
        replay.apply({ ...r, declined: false });
        continue;
      }
      categories.add(r.category);
      const show = !category || r.category === category;
      if (r.quote) {
        if (show) {
          report.first = Math.min(report.first ?? r.at, r.at);
          report.observations++;
          const fills = r.quote.fills;
          for (const s of report.scenarios)
            if (!fills.some((f) => f.stake === s.stake)) s.unpriced++;
        }
        const matched = new Map<number, CapitalQuote['fills'][number]>();
        // Filtering one category must not free capital locked by another.
        // The final payout is for display only. The replay receives it later.
        replay.apply({ ...r, payout: null, declined: r.reason === cashDecline }, (s, f) => {
          if (!show) return;
          if (!s.unlimited) matched.set(s.stake, f);
          add(
            report.scenarios.find((v) => v.stake === s.stake && v.unlimited === s.unlimited)!,
            f,
            r.payout,
          );
        });
        // The same contract quoted a second time is not a matched trade.
        if (report.paired.every((s) => matched.has(s.stake))) {
          for (const s of report.paired) add(s, matched.get(s.stake)!, r.payout);
        }
      }
      if (!show) continue;
      const cause =
        r.reason === cashDecline
          ? 'cash'
          : r.reason === oddsDecline
            ? 'odds'
            : r.reason === expiredLiquidity || r.reason === fullLiquidity
              ? 'liquidity'
              : null;
      if (!cause) continue;
      let profile = profiles.get(cause);
      if (!profile) {
        profile = { ...opportunity(cause), wallet: r.wallet, name };
        profiles.set(cause, profile);
        report.profiles.push(profile);
      }
      const total = report.discarded.find((v) => v.cause === cause)!;
      const key = cause + ':' + r.token;
      const fill =
        cause === 'cash' ? r.quote : r.alternative?.cause === cause ? r.alternative : null;
      const blocked = cause === 'cash' && !!r.quote?.otherLimit;
      for (const stat of [total, profile]) {
        stat.signals++;
        if (!unique.has(key)) stat.unique++;
        if (fill) stat.documented++;
        if (blocked) stat.otherLimit++;
        if (fill && !blocked && !priced.has(key)) add(stat, fill, r.payout);
      }
      unique.add(key);
      if (fill && !blocked) priced.add(key);
    }
    if (batch.rows.length < 500) break;
  }
  await client.query('close trial_efficiency');
  report.categories = [...categories].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  return report;
}
