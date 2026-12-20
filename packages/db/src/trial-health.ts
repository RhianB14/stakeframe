import { trialCoverageWait, type TrialReport } from '@stakeframe/shared';
import type { PoolClient } from 'pg';
import { trialBatches } from './trial-deliveries.js';

type Health = NonNullable<TrialReport['health']>;
const fields = `(extract(epoch from sampled_at)*1000)::float8 "at",outcome,elapsed_ms ms,pages,
 book_failures books, metadata_failures metadata, report_failed report,repaired,unresolved,recovery_failed "recoveryFailed"`;
const cycles = `from integration.polymarket_trial_cycle where user_id=$1 and sampled_at>=to_timestamp($2::float8/1000)`;

type Diagnostics = NonNullable<Health['diagnostics']>;
type SessionMember = { wallet: string; userName?: string };

// Attribute only the final refusal. A previous data retry followed by a
// balance, price, liquidity or leader-sale refusal is not a technical loss.
async function readDiagnostics(
  client: PoolClient,
  user: string,
  from: number,
  now: number,
  roster: SessionMember[],
): Promise<Diagnostics> {
  const { rows } = await client.query<
    Omit<Diagnostics, 'from' | 'examples' | 'profiles'> & {
      profiles: Omit<NonNullable<Diagnostics['profiles']>[number], 'name'>[];
      examples: Omit<Diagnostics['examples'][number], 'name'>[];
    }
  >(
    `with observed as materialized (
      select signal_at, wallet, token, signal_id, stage, detail->>'reason' as reason,
        detail ? 'dataRetry' as retry, detail ? 'recovered' as reread, detail->>'marketRead' as lookup
      from integration.polymarket_trial_signal
      where user_id=$1 and signal_at between $2 and $3 and stage in ('skipped','entered','queued')
    ), classified as materialized (
      select *, case
        when stage<>'skipped' then null
        when reason=$5 then 'coverage'
        when reason in ('Cobertura posterior ainda incompleta','Prazo encerrado antes da recuperação') then 'coverage'
        when reason in ('Respostas divergentes para a seleção','Contrato divergente na reconsulta') then 'conflict'
        when reason ~ '^(Prazo encerrado · )?(Dados do mercado indisponíveis|Livro de ofertas indisponível|Taxa não confirmada)( · |$)' then 'data'
      end cause from observed
    ), profiles as (
      select wallet,count(*)filter(where stage<>'queued')::int decided,
      count(*)filter(where cause='coverage')::int coverage,
      count(*)filter(where cause='data')::int data,
      count(*)filter(where cause='conflict')::int conflict,
      count(*)filter(where stage='queued' and reason=$4)::int waiting,
      count(*)filter(where stage='entered' and (retry or reread))::int recovered
      from classified group by wallet
    ), affected as (
      select * from classified where stage='skipped'
    ), latest as (
      select * from affected where cause is not null order by signal_at desc,wallet,token,signal_id limit 8
    )
    select count(*)::int skipped,
      count(*)filter(where cause='data')::int data,
      count(*)filter(where cause='data' and lookup='failed')::int "failedReads",
      count(*)filter(where cause='data' and lookup='unmatched')::int unmatched,
      count(*)filter(where cause='coverage')::int coverage,
      count(*)filter(where cause='conflict')::int conflict,
      count(distinct wallet)filter(where cause is not null)::int impacted,
      coalesce((select jsonb_agg(p order by (p.data+p.conflict+p.coverage) desc, p.waiting desc,p.decided desc,p.wallet) from profiles p),'[]'::jsonb) profiles,
      (select count(*)::int from observed where stage='entered' and (retry or reread)) recovered,
      (select count(*)::int from observed where stage='queued' and reason in
        ('Dados do mercado indisponíveis','Livro de ofertas indisponível','Taxa não confirmada')) waiting,
      (select nullif(clutch->>'sampled','0')::float8 from integration.polymarket_trial where user_id=$1) "clutchSample",
      (select nullif(clutch->>'cycle','0')::float8 from integration.polymarket_trial where user_id=$1) "clutchCycle",
      coalesce((select jsonb_agg(jsonb_build_object('at',l.signal_at,'wallet',l.wallet,
        'market',coalesce(s.detail->>'market','Mercado sem título'),'side',coalesce(s.detail->>'side',''),
        'reason',l.reason,'attempts',s.detail->'attempts','marketRead',l.lookup) order by l.signal_at desc,l.wallet,l.token,l.signal_id)
        from latest l join integration.polymarket_trial_signal s
          on s.user_id=$1 and s.wallet=l.wallet and s.token=l.token and s.signal_id=l.signal_id),'[]'::jsonb) examples
      from affected`,
    [user, from, now, trialCoverageWait, 'Fila de entradas cheia · ' + trialCoverageWait],
  );
  const result = rows[0]!;
  const names = new Map(roster.map((m) => [m.wallet.toLowerCase(), m.userName]));
  return {
    ...result,
    from,
    profiles: result.profiles.map((p) => ({
      ...p,
      name: names.get(p.wallet.toLowerCase()) || p.wallet,
    })),
    examples: result.examples.map((item) => ({
      ...item,
      name: names.get(item.wallet.toLowerCase()) || item.wallet,
    })),
  };
}

// Live telemetry has its own short read. It never replays strategies or loads the
// full history and never inherits a historic validation cut or category filter.
export async function readTrialHealth(
  client: PoolClient,
  user: string,
  session: {
    snapshot: Date;
    created_at: Date;
    feed: number;
    roster: SessionMember[];
    active: boolean;
    coverage: TrialReport['coverage'] | null;
  },
): Promise<Health> {
  const now = session.snapshot.getTime(),
    start = session.created_at.getTime();
  const latest = (
    await client.query<Health['incidents'][number] & Health['infrastructure']>(
      `select ${fields},cpu_pct cpu,ram_pct ram,disk_pct disk,backup ${cycles} order by sampled_at desc limit 1`,
      [user, start],
    )
  ).rows[0];
  const incidents = (
    await client.query<Health['incidents'][number]>(
      `select ${fields} ${cycles} and (outcome<>'ok' or metadata_failures>0 or book_failures>0 or report_failed or recovery_failed or repaired>0 or unresolved>0)
     order by sampled_at desc limit 12`,
      [user, Math.max(start, now - 86400000)],
    )
  ).rows;
  const hour = (
    await client.query<Health['hour'] & { since: number | null }>(
      `select count(*)::int cycles,(extract(epoch from min(sampled_at))*1000)::float8 since,
    count(*)filter(where outcome in ('cursor','pagination','both'))::int partial,
    count(*)filter(where outcome in ('feed','timeout','processing'))::int failed,
    count(*)filter(where outcome='feed')::int feeds,
    count(*)filter(where outcome in ('cursor','both'))::int cursors,
    count(*)filter(where outcome in ('pagination','both'))::int pagination,
    coalesce(sum(book_failures),0)::int books,coalesce(sum(metadata_failures),0)::int metadata,
    count(*)filter(where report_failed)::int reports,
    percentile_cont(0.5) within group(order by elapsed_ms) median,
    percentile_cont(0.95) within group(order by elapsed_ms) p95,
    count(*)filter(where backup='ready')::int "normalCount",
    count(*)filter(where backup='running')::int "duringCount",
    count(*)filter(where backup='ready' and outcome<>'ok')::int "normalFailures",
    count(*)filter(where backup='running' and outcome<>'ok')::int "duringFailures",
    count(*)filter(where elapsed_ms>=15000)::int slow,
    max(cpu_pct) "peakCpu",max(ram_pct) "peakRam",
    percentile_cont(0.95) within group(order by elapsed_ms) filter(where backup='ready') normal,
    percentile_cont(0.95) within group(order by elapsed_ms) filter(where backup='running') during
    ${cycles}`,
      [user, Math.max(start, now - 3600000)],
    )
  ).rows[0]!;
  // Count events in the observed window, not the session's cumulative gaps.
  // A recovery may refer to a gap that predates the rolling window.
  const from = Math.max(start, now - 86400000, session.coverage?.since ?? 0);
  const recoveryDay = session.coverage
    ? (
        await client.query<NonNullable<Health['recoveryDay']>>(
          `select $2::float8 as "from", count(*)::int cycles,
      count(*)filter(where outcome in ('cursor','pagination','both'))::int incomplete,
      count(*)filter(where outcome in ('processing','feed','timeout'))::int failed,
      count(*)filter(where recovery_failed)::int retries,
      coalesce(sum(repaired),0)::int repaired,coalesce(sum(unresolved),0)::int unresolved
      ${cycles} and sampled_at<=now()`,
          [user, from],
        )
      ).rows[0]
    : undefined;
  const recent = (
    await client.query<Health['recent']>(
      `select * from (
      select count(*)::int signals,count(*)filter(where stage='entered')::int entered,
        count(*)filter(where stage='skipped')::int skipped,count(*)filter(where stage='queued')::int waiting,
        count(*)filter(where stage='repeat')::int repeated
        from integration.polymarket_trial_signal where user_id=$1 and signal_at between $2 and $3
    ) s cross join (
      select count(*)::int entries,
        percentile_cont(0.5) within group(order by (data->>'at')::bigint-(data->>'signal')::bigint) median,
        percentile_cont(0.95) within group(order by (data->>'at')::bigint-(data->>'signal')::bigint) p95
      from integration.polymarket_trial_pick where user_id=$1 and opened_at>=to_timestamp($2::float8/1000)
    ) p cross join (
      select count(*)filter(where stage='queue')::int queue,min((data->>'signal')::float8)filter(where stage='queue') oldest,
      count(*)filter(where stage='open')::int open,
      count(*)filter(where stage='open' and data#>>'{exitQuote,proceeds}' is not null and
      (data#>>'{exitQuote,at}')::bigint>$2 and (data#>>'{exitQuote,at}')::bigint<=$3)::int priced
      from integration.polymarket_trial_pick where user_id=$1 and stage in ('queue','open')
    ) a`,
      [user, now - 300000, now],
    )
  ).rows[0]!;
  const deliveries = `from integration.polymarket_paper_telegram_delivery
    where user_id=$1 and trial_created=$2 and trial_window>=$3 and event_kind in ('entry','hourly','daily')`;
  const params = [user, start, now - 86400000];
  const delivery = (
    await client.query<Health['delivery'][number]>(
      `select delivery_state state,event_kind kind,count(*)::int count, max(trial_window)::float8 latest
    ${deliveries} group by delivery_state,event_kind order by latest desc`,
      params,
    )
  ).rows;
  const windows = (
    await client.query<Health['windows'][number]>(
      `select delivery_state state,event_kind kind,trial_part part,trial_window::float8 "at"
    ${deliveries} and trial_part is not null order by case when delivery_state in ('unconfirmed','failed') then 0 else 1 end,
      trial_window desc,event_kind,trial_part limit 16`,
      params,
    )
  ).rows;
  return {
    now,
    active: session.active,
    feed: session.feed ? session.feed * 1000 : null,
    observedSince: hour.since,
    diagnostics: await readDiagnostics(
      client,
      user,
      Math.max(start, now - 3600000),
      now,
      session.roster,
    ),
    recoveryDay,
    last: latest ?? null,
    incidents,
    hour,
    recent,
    delivery,
    windows,
    batches: await trialBatches(client, user, start, now - 86400000),
    infrastructure: {
      cpu: latest?.cpu ?? null,
      ram: latest?.ram ?? null,
      disk: latest?.disk ?? null,
      backup: latest?.backup ?? null,
    },
  };
}
