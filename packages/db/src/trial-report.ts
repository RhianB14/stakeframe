import {
  trialSelectionTiming,
  type TrialSelection,
  TRIAL_PAGE_SIZE,
  type TrialQuery,
  type TrialReport,
} from '@stakeframe/shared';
import type { PoolClient } from 'pg';
import { readLab, trialPicks, trialSignals, recoveredSignals } from './trial-lab.js';
import { readSpecialties } from './trial-specialties.js';
import { readValidation } from './trial-validation.js';
import { readTrialHealth } from './trial-health.js';
import { clutchReport } from './clutch-trial.js';

type Bucket = NonNullable<TrialReport['categories']>[number];
type Summary = TrialReport['results'][number];

function empty() {
  return {
    net: 0,
    cost: 0,
    fees: 0,
    open: 0,
    closed: 0,
    wins: 0,
    losses: 0,
    invested: 0,
    exposure: 0,
    queued: 0,
    oddsSum: 0,
    btc: 0,
    last: null,
  };
}
function add(target: Summary | Bucket, row: Bucket) {
  for (const field of [
    'net',
    'cost',
    'fees',
    'open',
    'closed',
    'wins',
    'losses',
    'invested',
    'exposure',
    'queued',
    'oddsSum',
    'btc',
  ] as const)
    target[field] = (target[field] ?? 0) + (row[field] ?? 0);
  target.last = Math.max(target.last ?? 0, row.last ?? 0) || null;
}

// All reads share one tenant-scoped, repeatable-read snapshot. Only aggregate
// data and one page of entries reach the browser. Laboratory replays stream
// the filtered positions in bounded batches on the server.
export async function readTrialReport(
  client: PoolClient,
  userId: string,
  org: string,
  query: TrialQuery,
): Promise<TrialReport> {
  const wallet = query.wallet?.toLowerCase() ?? null;
  const category = query.category ?? null;
  const none = { seen: null, gaps: 0, queued: 0, total: 0, results: [], latest: [] };
  if (query.clutch) return { ...none, clutch: await clutchReport(client, userId, org, query) };
  const {
    rows: [session],
  } = await client.query<{
    active: boolean;
    heartbeat: Date | null;
    snapshot: Date;
    created_at: Date;
    missed_windows: number;
    coverage: TrialReport['coverage'] | null;
    capital: number;
    roster_id: string;
    feed: number;
    settings: unknown;
    roster: { wallet: string; userName?: string; groups?: string[] }[];
  }>(
    `select now() as snapshot,t.heartbeat,t.created_at,t.missed_windows,t.roster,
       case when t.feed_recovery is not null then jsonb_build_object(
        'since',t.feed_recovery->'since','repaired',t.feed_recovery->'repaired',
        'unresolved',t.feed_recovery->'unresolved','pending',jsonb_array_length(t.feed_recovery->'pending'),
        'oldest',t.feed_recovery#>'{pending,-1,opened}','lastRepair',t.feed_recovery->'lastRepair',
        'lastLoss',t.feed_recovery->'lastLoss','lastFailure',t.feed_recovery->'lastFailure') end coverage,case when $3 then md5(t.roster::text) end roster_id,t.feed_at::float8 feed,c.polymarket_paper_state#>'{state,settings}' settings,
       (c.polymarket_paper_state#>>'{state,settings,paperCapital}')::float8 capital,
       (c.polymarket_paper_state#>>'{state,startedAt}' is not null and c.polymarket_paper_state#>>'{state,real,requestedAt}' is null
        and coalesce(c.polymarket_paper_state#>>'{state,settings,paperUniverse}','0')::int>0) active
     from integration.polymarket_trial t join core.onboarding_state c using(user_id)
     where t.user_id=$1 and c.organization_id=$2`,
    [userId, org, !!query.validation || !!query.specialties],
  );
  if (!session) return none;
  if (query.specialties) {
    return {
      ...none,
      seen: session.heartbeat?.toISOString() ?? null,
      started: session.created_at.toISOString(),
      gaps: session.missed_windows,
      total: session.roster.length,
      specialties: await readSpecialties(client, userId, query, session),
    };
  }
  // Only read the timestamp and the sizes of the two Top 20 lists.
  const latest =
    !wallet && !query.lab
      ? (
          await client.query<NonNullable<TrialSelection['latest']>>(
            `select cutoff::text as date,(snapshot->>'captured')::float8 as captured,
      least(20,jsonb_array_length(snapshot->'selected')) as current,
      least(20,jsonb_array_length(snapshot->'old')) as previous
     from integration.polymarket_trial_cohort
     where user_id=$1 and cutoff<=(now() at time zone 'America/Sao_Paulo')::date
     order by cutoff desc limit 1`,
            [userId],
          )
        ).rows[0]
      : undefined;
  const selection = {
    ...trialSelectionTiming(
      session.snapshot.getTime(),
      session.created_at.getTime(),
      session.active,
      latest?.captured,
    ),
    ...(latest ? { latest } : {}),
  };
  if (query.health) {
    const health = await readTrialHealth(client, userId, session);
    return {
      ...none,
      health,
      coverage: session.coverage ?? undefined,
      selection,
      queued: health.recent.queue,
      seen: session.heartbeat?.toISOString() ?? null,
      started: session.created_at.toISOString(),
      gaps: session.missed_windows,
      total: session.roster.length,
    };
  }
  if (query.validation && !wallet) {
    const validation = await readValidation(client, userId, query, session);
    return {
      ...none,
      seen: session.heartbeat?.toISOString() ?? null,
      started: session.created_at.toISOString(),
      gaps: session.missed_windows,
      total: session.roster.length,
      validation,
      selection,
    };
  }
  const members: NonNullable<TrialReport['members']> = session.roster
    .filter((m) => !wallet || m.wallet === wallet)
    .map((m) => ({ wallet: m.wallet, name: m.userName || m.wallet, groups: m.groups ?? [] }));
  if (wallet && !members.length) return none;
  if (query.compare && (wallet || !members.some((m) => m.wallet === query.compare?.toLowerCase())))
    return none;
  if (query.lab)
    return {
      ...none,
      seen: session.heartbeat?.toISOString() ?? null,
      experiment: await readLab(client, userId, query, session),
    };
  if (session.coverage) {
    type Counts = NonNullable<(typeof members)[number]['recovery']>;
    const late = await client.query<Counts & { wallet: string }>(
      `
      select wallet,count(*)::int signals,count(*)filter(where stage='entered')::int entered,
        count(*)filter(where stage='queued')::int queued,count(*)filter(where stage='repeat')::int repeated,
        count(*)filter(where stage='skipped')::int skipped from ${category ? recoveredSignals : 'integration.polymarket_trial_signal'}
        where user_id=$1 and detail ? 'recovered' and ($2::text is null or wallet=$2) and ($3::text is null or detail->>'category'=$3) group by wallet`,
      [userId, wallet, category],
    );
    const byWallet = new Map(late.rows.map(({ wallet, ...counts }) => [wallet, counts]));
    for (const m of members) {
      const evidence = byWallet.get(m.wallet);
      if (evidence) m.recovery = evidence;
    }
  }
  const { rows } = await client.query<
    Bucket & {
      wallet: string;
      name: string;
      delta: number;
      priced: number;
      proceeds: number;
      markedNet: number;
      closedFees: number;
      copyCost: number;
      copyCount: number;
      delaySum: number;
    }
  >(
    // Unpack each enriched pick once. Repeating JSON operators here also repeats
    // the inferred BTC round expression and decompresses the same wide row.
    `select wallet, x.category, max(x.name) name,
       coalesce(sum(x.pnl),0)::float8 net,
       count(q.proceeds)::int priced,
       count(*)filter(where stage<>'queue' and x.price>0 and x.odd>0)::int "copyCount",
       coalesce(sum(100*((x.stake+x."entryFee")/nullif(x.stake*x.odd,0)-x.price))
         filter(where stage<>'queue' and x.price>0),0)::float8 "copyCost",
       coalesce(sum((x.at-x.signal)/1000.0)filter(where stage<>'queue' and x.price>0),0)::float8 "delaySum",
       coalesce(sum(q.proceeds),0)::float8 proceeds,
       coalesce(sum(q.proceeds + d.delta),0)::float8 as "markedNet",
       coalesce(sum(x.fees) filter(where stage='closed'),0)::float8 as "closedFees",
       coalesce(sum(x.stake+x."entryFee") filter(where stage='closed'),0)::float8 cost,
       coalesce(sum(x.stake+x."entryFee") filter(where stage='open'),0)::float8 exposure,
       coalesce(sum(x.stake),0)::float8 invested,
       coalesce(sum(x.fees),0)::float8 fees,
       coalesce(sum(x.odd),0)::float8 as "oddsSum",
       coalesce(sum(d.delta),0)::float8 delta,
       count(*)filter(where stage='open')::int open,count(*)filter(where stage='closed')::int closed,
       count(*)filter(where stage='queue')::int queued,
       count(*)filter(where x.pnl>0)::int wins,
       count(*)filter(where x.pnl<0)::int losses,
       count(*)filter(where stage<>'queue' and x.category='Bitcoin · 5 min')::int btc,
       max(x.at)::float8 last
     from ${trialPicks}
     cross join lateral jsonb_to_record(data) as x(
       category text, name text, pnl numeric, price numeric, odd numeric, stake numeric,
       "entryFee" numeric, fees numeric, received numeric, at bigint, signal bigint, "exitQuote" jsonb)
     cross join lateral (select coalesce(x.received,0)-x.stake-x.fees as delta) d
     cross join lateral (select case when stage='open'
       and (x."exitQuote"->>'at')::bigint > extract(epoch from now())*1000-300000
       and (x."exitQuote"->>'at')::bigint <= extract(epoch from now())*1000
       then (x."exitQuote"->>'proceeds')::numeric end as proceeds) q
     where user_id=$1 and ($2::text is null or wallet=$2)
     group by wallet,x.category order by wallet,x.category`,
    [userId, wallet],
  );
  const results = new Map<string, Summary>();
  const categories = new Map<string, Bucket>();
  const valuation = { asOf: session.snapshot.toISOString(), priced: 0, openNet: 0, closedFees: 0 };
  let selectedOpen = 0,
    selectedClosed = 0;
  let queued = 0,
    priced = 0,
    proceeds = 0,
    open = 0;
  for (const row of rows) {
    priced += row.priced;
    proceeds += row.proceeds;
    open += row.open;
    const bucket = categories.get(row.category) ?? { ...empty(), category: row.category };
    add(bucket, row);
    categories.set(row.category, bucket);
    const r = results.get(row.wallet) ?? {
      ...empty(),
      name: row.name,
      wallet: row.wallet,
      cash: session.capital,
    };
    // A category never receives a new bankroll. Cash always includes every
    // category and any partial proceeds for this wallet.
    r.cash += row.delta;
    if (!category || row.category === category) {
      // A quote is net of simulated exit fees. The cash delta already includes entry fees.
      valuation.priced += row.priced;
      valuation.openNet += row.markedNet;
      valuation.closedFees += row.closedFees;
      add(r, row);
      r.copyCount = (r.copyCount ?? 0) + row.copyCount;
      r.copyCost = (r.copyCost ?? 0) + row.copyCost;
      r.delaySum = (r.delaySum ?? 0) + row.delaySum;
      queued += row.queued ?? 0;
      selectedOpen += row.open;
      selectedClosed += row.closed;
    }
    results.set(row.wallet, r);
  }
  const filter = `user_id=$1 and ($2::text is null or wallet=$2) and ($3::text is null or data->>'category'=$3)`;
  // Enrichment changes slug and category only. Time and P&L need that join
  // only when the user explicitly filters by the inferred category.
  const timeline = category ? trialPicks : 'integration.polymarket_trial_pick';
  const elapsed = Date.now() - session.created_at.getTime();
  const curve = await client.query<{ at: number; net: number; closed: number }>(
    `
    select (extract(epoch from max(settled_at))*1000)::float8 as at,
      sum((data->>'pnl')::numeric)::float8 as net,count(*)::int closed
    from ${timeline} where ${filter} and stage='closed' group by date_bin($4::interval,settled_at,timestamptz '2000-01-01 00:00:00-03') order by 1`,
    [
      userId,
      wallet,
      category,
      elapsed <= 6 * 3600000 ? '5 minutes' : elapsed <= 72 * 3600000 ? '1 hour' : '1 day',
    ],
  );
  const stage = query.stage ?? null;
  const offset = ((query.page ?? 1) - 1) * TRIAL_PAGE_SIZE;
  // Filter on the original pick before the optional Bitcoin category enrichment.
  const dateExpr = `to_char(event_at at time zone 'America/Sao_Paulo','YYYY-MM-DD')`;
  const calendar = query.calendar
    ? await client.query(
        `select day,sum(entries)::int entries,sum(closed)::int closed,sum(net)::float8 net,
    sum(fees)::float8 fees,sum(fallback)::int fallback,
    coalesce(jsonb_agg(jsonb_build_object('month',placed,'entries',entries) order by placed)
      filter(where placed<>left(day,7)), '[]'::jsonb) as "otherMonths"
    from (
      select to_char(coalesce(x.start,opened_at) at time zone 'America/Sao_Paulo','YYYY-MM-DD') as day,
        to_char(opened_at at time zone 'America/Sao_Paulo','YYYY-MM') as placed,
        count(*) entries,count(*)filter(where stage='closed') closed,coalesce(sum(x.pnl),0) net,
        sum(x.fees) fees,count(*)filter(where x.start is null) fallback
      from ${timeline}
      cross join lateral jsonb_to_record(data) as x(start timestamptz,pnl numeric,fees numeric)
      where ${filter} and stage<>'queue' group by 1,2
    ) calendar_days group by day order by day`,
        [userId, wallet, category],
      )
    : null;
  const showSignals =
    stage === 'signals' || stage === 'skipped' || stage === 'repeat' || stage === 'entered';
  const signalWhere = `user_id=$1 and ($2::text is null or wallet=$2) and ($3::text is null or detail->>'category'=$3)`;
  for (const member of members)
    if (member.recovery) member.recovery.cash = results.get(member.wallet)?.cash ?? session.capital;
  const signalCategories =
    wallet || showSignals
      ? await client.query(
          `select distinct detail->>'category' category from ${trialSignals} where user_id=$1 and ($2::text is null or wallet=$2) and detail->>'category' is not null`,
          [userId, wallet],
        )
      : null;
  const decisions =
    wallet || showSignals
      ? await client.query(
          `select count(*)filter(where stage='entered')::int entered,
    count(*)filter(where stage='queued')::int queued,count(*)filter(where stage='skipped')::int skipped,
    count(*)filter(where stage='repeat')::int repeat from ${trialSignals} where ${signalWhere}`,
          [userId, wallet, category],
        )
      : null;
  const signals = showSignals
    ? await client.query(
        `select count(*)over()::int matched,wallet,token,signal_at::float8 signal,signal_id id,stage,detail
    from ${trialSignals} where ${signalWhere} and ($4::text='signals' or stage=$4)
    and ($7::text is null or strpos(lower(concat_ws(' ',detail->>'market',detail->>'side',detail->>'category',detail->>'reason',wallet)),lower($7))>0)
    order by signal_at desc,wallet,token,signal_id limit $5 offset $6`,
        [userId, wallet, category, stage, TRIAL_PAGE_SIZE, offset, query.search ?? null],
      )
    : null;
  // The summary already counted this scope in the same repeatable-read snapshot.
  // Without a window count PostgreSQL can stop the entry index scan at one page.
  // The grid and its ledger share the same event date (including the fallback)
  // and snapshot. A selected day takes precedence over the visible month.
  const month = calendar && !query.day && stage !== 'queue' ? query.month : undefined;
  const period = query.day ?? month;
  const periodDays = period ? calendar?.rows.filter((r) => r.day.startsWith(period)) : undefined;
  const useSummary = !query.search && (!period || (calendar !== null && stage !== 'queue'));
  const closedCount = periodDays?.reduce((n, r) => n + r.closed, 0) ?? selectedClosed;
  const openCount = periodDays
    ? periodDays.reduce((n, r) => n + r.entries, 0) - closedCount
    : selectedOpen;
  const pageCount =
    stage === 'open'
      ? openCount
      : stage === 'closed'
        ? closedCount
        : stage === 'queue'
          ? queued
          : openCount + closedCount;
  // The unsearched count is an upper bound even when a search narrows the page.
  // An empty period must not scan the full enriched ledger just to return [].
  const entries =
    showSignals || offset >= pageCount
      ? { rows: [] }
      : await client.query(
          `select data #- '{lab,leader}' #- '{lab,follow}' #- '{lab,target}' #- '{lab,snapshot}' as data,
      ${useSummary ? 'null' : 'count(*)over()::int'} matched from ${trialPicks}
    where ${filter} and (case when $4::text is null then stage<>'queue' else stage=$4 end)
    and ($7::text is null or ${month ? 'left(' + dateExpr + ',7)' : dateExpr}=$7)
    and ($8::text is null or strpos(lower(concat_ws(' ',data->>'market',data->>'side',data->>'category',data->>'name',wallet)),lower($8))>0)
    order by opened_at desc,(data->>'signal')::bigint desc,wallet,token limit $5 offset $6`,
          [
            userId,
            wallet,
            category,
            stage,
            TRIAL_PAGE_SIZE,
            offset,
            period ?? null,
            query.search ?? null,
          ],
        );
  return {
    ...(!wallet ? { selection } : {}),
    seen: session.heartbeat?.toISOString() ?? null,
    started: session.created_at.toISOString(),
    gaps: session.missed_windows,
    total: session.roster.length,
    queued,
    members,
    coverage: session.coverage ?? undefined,
    curve: curve.rows,
    valuation,
    matched: showSignals
      ? (signals?.rows[0]?.matched ?? 0)
      : useSummary
        ? pageCount
        : (entries.rows[0]?.matched ?? 0),
    signalCategories: signalCategories?.rows.map((r) => r.category),
    bank: {
      open,
      priced,
      proceeds,
      free:
        session.capital * members.length +
        [...results.values()].reduce((sum, r) => sum + r.cash - session.capital, 0),
      min: [...results.values()].reduce(
        (min, r) => Math.min(min, r.cash),
        results.size < members.length ? session.capital : Number.MAX_VALUE,
      ),
    },
    days: calendar?.rows,
    decisions: decisions?.rows[0],
    signals: signals?.rows.map(({ detail, ...row }) => ({ ...detail, ...row })),
    categories: [...categories.values()].sort(
      (a, b) => b.open + b.closed - a.open - a.closed || a.category.localeCompare(b.category),
    ),
    results: [...results.values()]
      .filter((r) => wallet || r.open + r.closed > 0)
      .sort(
        (a, b) =>
          Number(b.closed > 0) - Number(a.closed > 0) ||
          b.net - a.net ||
          a.wallet.localeCompare(b.wallet),
      ),
    latest: stage === 'queue' ? [] : entries.rows.map((r) => r.data),
    pending: stage === 'queue' ? entries.rows.map((r) => r.data) : [],
  };
}
