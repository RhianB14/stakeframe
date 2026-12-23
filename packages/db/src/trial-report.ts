import {
  trialSelectionTiming,
  type TrialSelection,
  TRIAL_PAGE_SIZE,
  type TrialQuery,
  type TrialReport,
} from '@stakeframe/shared';
import type { PoolClient } from 'pg';
import { readLab, trialFacts, trialPicks, trialSignals, recoveredSignals } from './trial-lab.js';
import { isRanking, type TrialRankings } from './trial-ranking.js';
import { readSpecialties } from './trial-specialties.js';
import { readValidation } from './trial-validation.js';
import { readTrialHealth } from './trial-health.js';
import { readEfficiency } from './trial-efficiency.js';
import { readCapital } from './trial-capital.js';
import { readOpportunities } from './trial-opportunities.js';
import { clutchReport } from './clutch-trial.js';
import { countSchedules, reviewSchedules } from './trial-agenda.js';
import { readTrialPairs } from './trial-pairing.js';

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
// data and one page of entries, or a bounded profile comparison, reach the browser. Laboratory replays stream
// the filtered positions in bounded batches on the server.
export async function readTrialReport(
  client: PoolClient,
  userId: string,
  org: string,
  query: TrialQuery,
  rankings?: TrialRankings,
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
  if (query.pairing) {
    return {
      ...none,
      seen: session.heartbeat?.toISOString() ?? null,
      started: session.created_at.toISOString(),
      gaps: session.missed_windows,
      ...(await readTrialPairs(client, userId, query, session.snapshot)),
    };
  }
  if (query.capital) {
    return {
      ...none,
      total: session.roster.length,
      gaps: session.missed_windows,
      seen: session.heartbeat?.toISOString() ?? null,
      started: session.created_at.toISOString(),
      ...(query.capital === 'opportunities'
        ? { opportunities: await readOpportunities(client, userId, session, query) }
        : query.capital === 'efficiency'
          ? { efficiency: await readEfficiency(client, userId, session, wallet, category) }
          : { capital: await readCapital(client, userId, session, wallet, query.page ?? 1) }),
    };
  }
  if (query.review) {
    if (!query.calendar || (!query.day && !query.month)) return none;
    return {
      ...none,
      started: session.created_at.toISOString(),
      seen: session.heartbeat?.toISOString() ?? null,
      ...(await reviewSchedules(client, userId, query)),
    };
  }
  const ranking = isRanking(query) ? rankings : undefined;
  const scope = JSON.stringify([org, userId, session.created_at, category, query.calendar]);
  if (ranking && query.ranking === 'finish') {
    const cached = ranking.finish(scope, query.revision);
    if (cached) return cached;
  }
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
      reopened: number;
      reclosed: number;
      reCost: number;
      reNet: number;
    }
  >(
    // The narrow projection is kept in the same transaction as each ledger
    // change. Quotes still expire at the time of this repeatable-read snapshot.
    `select wallet, x.category, max(x.name) name,
       coalesce(sum(x.pnl),0)::float8 net,
       count(q.proceeds)::int priced,
       count(*)filter(where x.copied)::int "copyCount",
       coalesce(sum(x.copy_cost),0)::float8 "copyCost",
       coalesce(sum(x.delay),0)::float8 "delaySum",
       coalesce(sum(q.proceeds),0)::float8 proceeds,
       coalesce(sum(q.proceeds + x.delta),0)::float8 as "markedNet",
       coalesce(sum(x.fees) filter(where stage='closed'),0)::float8 as "closedFees",
       coalesce(sum(x.basis) filter(where stage='closed'),0)::float8 cost,
       count(*)filter(where x.cycle>1 and stage='open')::int reopened,
       count(*)filter(where x.cycle>1 and stage='closed')::int reclosed,
       coalesce(sum(x.basis) filter(where x.cycle>1 and stage='closed'),0)::float8 "reCost",
       coalesce(sum(x.pnl) filter(where x.cycle>1 and stage='closed'),0)::float8 "reNet",
       coalesce(sum(x.basis) filter(where stage='open'),0)::float8 exposure,
       coalesce(sum(x.stake),0)::float8 invested,
       coalesce(sum(x.fees),0)::float8 fees,
       coalesce(sum(x.odd),0)::float8 as "oddsSum",
       coalesce(sum(x.delta),0)::float8 delta,
       count(*)filter(where stage='open')::int open,count(*)filter(where stage='closed')::int closed,
       count(*)filter(where stage='queue')::int queued,
       count(*)filter(where x.pnl>0)::int wins,
       count(*)filter(where x.pnl<0)::int losses,
       count(*)filter(where stage<>'queue' and x.category='Bitcoin · 5 min')::int btc,
       max(x.at)::float8 last
     from ${trialFacts}
     cross join lateral (select case when stage='open'
       and x.quote_at > extract(epoch from now())*1000-300000
       and x.quote_at <= extract(epoch from now())*1000
       then x.proceeds end as proceeds) q
     where user_id=$1 and ($2::text is null or wallet=$2)
     group by wallet,x.category order by wallet,x.category`,
    [userId, wallet],
  );
  const results = new Map<string, Summary>();
  const reentries = { open: 0, closed: 0, cost: 0, net: 0 };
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
      reentries.open += row.reopened;
      reentries.closed += row.reclosed;
      reentries.cost += row.reCost;
      reentries.net += row.reNet;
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
  const timeline = category ? trialFacts : 'integration.trial_pick_fact x';
  const factFilter =
    'user_id=$1 and ($2::text is null or wallet=$2) and ($3::text is null or x.category=$3)';
  const elapsed = Date.now() - session.created_at.getTime();
  const curve = await client.query<{ at: number; net: number; closed: number }>(
    `
    select (extract(epoch from max(event_at))*1000)::float8 as at,
      sum(x.pnl)::float8 as net,count(*)::int closed
    from ${timeline}
    cross join lateral (select coalesce(x.event_start::timestamptz,opened_at) event_at) d
    where ${factFilter} and stage='closed' group by date_bin($4::interval,event_at,timestamptz '2000-01-01 00:00:00-03') order by 1`,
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
      select to_char(coalesce(x.event_start::timestamptz,opened_at) at time zone 'America/Sao_Paulo','YYYY-MM-DD') as day,
        to_char(opened_at at time zone 'America/Sao_Paulo','YYYY-MM') as placed,
        count(*) entries,count(*)filter(where stage='closed') closed,coalesce(sum(x.pnl),0) net,
        sum(x.fees) fees,count(*)filter(where x.event_start is null) fallback
      from ${timeline}
      where ${factFilter} and stage<>'queue' group by 1,2
    ) calendar_days group by day order by day`,
        [userId, wallet, category],
      )
    : null;
  const showSignals =
    stage === 'signals' || stage === 'skipped' || stage === 'repeat' || stage === 'entered';
  const signalWhere = `user_id=$1 and ($2::text is null or wallet=$2) and ($3::text is null or detail->>'category'=$3)`;
  for (const member of members)
    if (member.recovery) member.recovery.cash = results.get(member.wallet)?.cash ?? session.capital;
  // Group once for the category selector and the audit counts. A plain page
  // can now stop at its last signal rather than count every matching row again.
  let signalCategories: string[] | undefined;
  let decisions: TrialReport['decisions'];
  let decisionCount = 0;
  if (wallet || showSignals) {
    const totals = await client.query<
      NonNullable<TrialReport['decisions']> & { category: string | null }
    >(
      `
      select detail->>'category' category,
        count(*)filter(where stage='entered')::int entered,
        count(*)filter(where stage='queued')::int queued,
        count(*)filter(where stage='skipped')::int skipped,
        count(*)filter(where stage='repeat')::int repeat
      from ${trialSignals} where user_id=$1 and ($2::text is null or wallet=$2) group by 1`,
      [userId, wallet],
    );
    decisions = { entered: 0, queued: 0, skipped: 0, repeat: 0 };
    signalCategories = [];
    for (const row of totals.rows) {
      if (row.category !== null) signalCategories.push(row.category);
      if (category !== null && row.category !== category) continue;
      for (const key of ['entered', 'queued', 'skipped', 'repeat'] as const) {
        decisions[key] += row[key];
        if (stage === 'signals' || stage === key) decisionCount += row[key];
      }
    }
  }
  const signals =
    showSignals && offset < decisionCount
      ? await client.query(
          `select ${query.search ? 'count(*)over()::int' : 'null'} matched,wallet,token,signal_at::float8 signal,signal_id id,stage,detail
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
  // Only drill into the original JSON for the calendar period in view. A
  // missing start always uses opened_at, so this range can use trial_entry.
  let scheduleCounts: TrialReport['scheduleCounts'];
  if (periodDays && period && stage !== 'queue') {
    const fallback = periodDays.reduce((n, r) => n + r.fallback, 0);
    const counts = {
      period,
      confirmed: periodDays.reduce((n, r) => n + r.entries, 0) - fallback,
      flexible: 0,
      conflict: 0,
      pending: fallback,
      unavailable: 0,
    };
    if (fallback) {
      Object.assign(counts, await countSchedules(client, userId, query));
      counts.pending = fallback - counts.flexible - counts.conflict - counts.unavailable;
    }
    scheduleCounts = counts;
  }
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
    ranking || showSignals || offset >= pageCount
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
  const report: TrialReport = {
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
    reentries,
    matched: showSignals
      ? query.search
        ? (signals?.rows[0]?.matched ?? 0)
        : decisionCount
      : useSummary
        ? pageCount
        : (entries.rows[0]?.matched ?? 0),
    signalCategories,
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
    scheduleCounts,
    decisions,
    signals: showSignals
      ? (signals?.rows ?? []).map(({ detail, ...row }) => ({ ...detail, ...row }))
      : undefined,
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
  return ranking ? ranking.send(scope, query, report) : report;
}
