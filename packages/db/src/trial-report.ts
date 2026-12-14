import { TRIAL_PAGE_SIZE, type TrialQuery, type TrialReport } from '@stakeframe/shared';
import type { PoolClient } from 'pg';
import { readLab, trialPicks, trialSignals } from './trial-lab.js';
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
    capital: number;
    roster_id: string;
    feed: number;
    settings: unknown;
    roster: { wallet: string; userName?: string; groups?: string[] }[];
  }>(
    `select now() as snapshot,t.heartbeat,t.created_at,t.missed_windows,t.roster,case when $3 then md5(t.roster::text) end roster_id,t.feed_at::float8 feed,c.polymarket_paper_state#>'{state,settings}' settings,
       (c.polymarket_paper_state#>>'{state,settings,paperCapital}')::float8 capital,
       (c.polymarket_paper_state#>>'{state,startedAt}' is not null and c.polymarket_paper_state#>>'{state,real,requestedAt}' is null
        and coalesce(c.polymarket_paper_state#>>'{state,settings,paperUniverse}','0')::int>0) active
     from integration.polymarket_trial t join core.onboarding_state c using(user_id)
     where t.user_id=$1 and c.organization_id=$2`,
    [userId, org, !!query.validation],
  );
  if (!session) return none;
  if (query.health) {
    const health = await readTrialHealth(client, userId, session);
    return {
      ...none,
      health,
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
    };
  }
  const members = session.roster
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
    `select wallet, data->>'category' category, max(data->>'name') name,
       coalesce(sum((data->>'pnl')::numeric),0)::float8 net,
       count(q.proceeds)::int priced,
       count(*)filter(where stage<>'queue' and (data->>'price')::numeric>0 and (data->>'odd')::numeric>0)::int "copyCount",
       coalesce(sum(100*(((data->>'stake')::numeric+(data->>'entryFee')::numeric)/
       nullif((data->>'stake')::numeric*(data->>'odd')::numeric,0)-(data->>'price')::numeric))filter(where stage<>'queue' and (data->>'price')::numeric>0),0)::float8 "copyCost",
       coalesce(sum(((data->>'at')::bigint-(data->>'signal')::bigint)/1000.0)filter(where stage<>'queue' and (data->>'price')::numeric>0),0)::float8 "delaySum",
       coalesce(sum(q.proceeds),0)::float8 proceeds,
       coalesce(sum(q.proceeds + d.delta),0)::float8 as "markedNet",
       coalesce(sum((data->>'fees')::numeric) filter(where stage='closed'),0)::float8 as "closedFees",
       coalesce(sum((data->>'stake')::numeric+(data->>'entryFee')::numeric) filter(where stage='closed'),0)::float8 cost,
       coalesce(sum((data->>'stake')::numeric+(data->>'entryFee')::numeric) filter(where stage='open'),0)::float8 exposure,
       coalesce(sum((data->>'stake')::numeric),0)::float8 invested,
       coalesce(sum((data->>'fees')::numeric),0)::float8 fees,
       coalesce(sum((data->>'odd')::numeric),0)::float8 as "oddsSum",
       coalesce(sum(d.delta),0)::float8 delta,
       count(*)filter(where stage='open')::int open,count(*)filter(where stage='closed')::int closed,
       count(*)filter(where stage='queue')::int queued,
       count(*)filter(where (data->>'pnl')::numeric>0)::int wins,
       count(*)filter(where (data->>'pnl')::numeric<0)::int losses,
       count(*)filter(where stage<>'queue' and data->>'category'='Bitcoin · 5 min')::int btc,
       max((data->>'at')::bigint)::float8 last
     from ${trialPicks}
     cross join lateral (select coalesce((data->>'received')::numeric,0)-(data->>'stake')::numeric-(data->>'fees')::numeric as delta) d
     cross join lateral (select case when stage='open'
       and (data#>>'{exitQuote,at}')::bigint > extract(epoch from now())*1000-300000
       and (data#>>'{exitQuote,at}')::bigint <= extract(epoch from now())*1000
       then (data#>>'{exitQuote,proceeds}')::numeric end as proceeds) q
     where user_id=$1 and ($2::text is null or wallet=$2)
     group by wallet,data->>'category' order by wallet,category`,
    [userId, wallet],
  );
  const results = new Map<string, Summary>();
  const categories = new Map<string, Bucket>();
  const valuation = { asOf: session.snapshot.toISOString(), priced: 0, openNet: 0, closedFees: 0 };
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
    }
    results.set(row.wallet, r);
  }
  const filter = `user_id=$1 and ($2::text is null or wallet=$2) and ($3::text is null or data->>'category'=$3)`;
  const elapsed = Date.now() - session.created_at.getTime();
  const curve = await client.query<{ at: number; net: number; closed: number }>(
    `
    select (extract(epoch from max(settled_at))*1000)::float8 as at,
      sum((data->>'pnl')::numeric)::float8 as net,count(*)::int closed
    from ${trialPicks} where ${filter} and stage='closed' group by date_bin($4::interval,settled_at,timestamptz '2000-01-01 00:00:00-03') order by 1`,
    [
      userId,
      wallet,
      category,
      elapsed <= 6 * 3600000 ? '5 minutes' : elapsed <= 72 * 3600000 ? '1 hour' : '1 day',
    ],
  );
  const stage = query.stage ?? null;
  const offset = ((query.page ?? 1) - 1) * TRIAL_PAGE_SIZE;
  const dateExpr = `to_char(coalesce((data->>'start')::timestamptz,opened_at) at time zone 'America/Sao_Paulo','YYYY-MM-DD')`;
  const calendar = query.calendar
    ? await client.query(
        `select ${dateExpr} as day,count(*)::int entries,
    count(*)filter(where stage='closed')::int closed,coalesce(sum((data->>'pnl')::numeric),0)::float8 net,
    sum((data->>'fees')::numeric)::float8 fees,count(*)filter(where data->>'start' is null)::int fallback
    from ${trialPicks} where ${filter} and stage<>'queue' group by 1 order by 1`,
        [userId, wallet, category],
      )
    : null;
  const showSignals =
    stage === 'signals' || stage === 'skipped' || stage === 'repeat' || stage === 'entered';
  const signalWhere = `user_id=$1 and ($2::text is null or wallet=$2) and ($3::text is null or detail->>'category'=$3)`;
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
  const entries = showSignals
    ? { rows: [] }
    : await client.query(
        `select data #- '{lab,leader}' #- '{lab,follow}' #- '{lab,target}' #- '{lab,snapshot}' as data,
      count(*)over()::int matched from ${trialPicks}
    where ${filter} and (case when $4::text is null then stage<>'queue' else stage=$4 end)
    and ($7::text is null or ${dateExpr}=$7)
    and ($8::text is null or strpos(lower(concat_ws(' ',data->>'market',data->>'side',data->>'category',data->>'name',wallet)),lower($8))>0)
    order by opened_at desc,(data->>'signal')::bigint desc,wallet,token limit $5 offset $6`,
        [
          userId,
          wallet,
          category,
          stage,
          TRIAL_PAGE_SIZE,
          offset,
          query.day ?? null,
          query.search ?? null,
        ],
      );
  return {
    seen: session.heartbeat?.toISOString() ?? null,
    started: session.created_at.toISOString(),
    gaps: session.missed_windows,
    total: session.roster.length,
    queued,
    members,
    curve: curve.rows,
    valuation,
    matched: showSignals ? (signals?.rows[0]?.matched ?? 0) : (entries.rows[0]?.matched ?? 0),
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
