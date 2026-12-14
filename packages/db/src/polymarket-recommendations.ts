import {
  daySeconds,
  type PolymarketFavorite,
  type RecommendationClassification,
  type RecommendationCoverage,
  type RecommendationFilters,
  type RecommendationItem,
  type RecommendationListQuery,
  type RecommendationMetricRow,
  type RecommendationMetrics,
} from '@stakeframe/shared';
import type { Database } from './index.js';

type Claim = { wallet: string; attemptedAt: string };
type ProfileRow = {
  wallet: string;
  name: string;
  coverage: RecommendationCoverage;
  updated_at: string | Date | null;
  covered_from: number | null;
  following: boolean;
  copying: boolean;
  metrics: RecommendationMetrics | null;
};

const orderings: Record<RecommendationListQuery['sort'], string> = {
  consistency: `(1 + (metrics->>'positiveWeeks')::numeric) / (2 + (metrics->>'activeWeeks')::numeric)
    desc nulls last, (metrics->>'activeWeeks')::int desc nulls last,
    (metrics->>'drawdown')::numeric asc nulls last, (metrics->>'units')::numeric desc nulls last`,
  units: "(metrics->>'units')::numeric desc nulls last",
  roi: "(metrics->>'roi')::numeric desc nulls last",
  profit: "(metrics->>'profit')::numeric desc nulls last",
  drawdown: "(metrics->>'drawdown')::numeric asc nulls last",
  concentration: "(metrics->>'bestShare')::numeric asc nulls last",
  positions: 'sample desc nulls last',
  activity: 'last_activity desc nulls last',
};

// Read each requested slice through the scope index once. Joining profiles
// directly to the full metric history can cause a random lookup per wallet.
function scopedProfiles(filters: RecommendationFilters, compare = false) {
  // The comparison endpoint requests a small, explicit set rather than a ranking.
  const restrictWallets = compare ? 'and wallet = any($8::text[])' : '';
  const overall =
    filters.category === 'OVERALL' && !filters.sport && !filters.league && !filters.market;
  return `
  with scoped as materialized (
    select wallet,complete,sample,last_activity,${compare ? 'metrics' : "metrics-'curve' metrics"}
    from integration.polymarket_recommendation_metric
    where days=$1 and category=$2 and sport=$3 and league=$4 and market=$5 ${restrictWallets}
  ), ${
    overall
      ? ''
      : `baseline as materialized (
    select wallet,complete from integration.polymarket_recommendation_metric
    where days=$1 and category='OVERALL' and sport='' and league='' and market='' ${restrictWallets}
  ),`
  } favorites as (
    select * from jsonb_to_recordset($6::jsonb)
      as f(wallet text, name text, paused boolean)
  ), profiles as (
    select coalesce(p.wallet,f.wallet) wallet, coalesce(nullif(p.user_name,''),f.name,'') name,
      case
        when p.coverage='failed' then 'failed'
        when p.collected_at is null then 'pending'
        when p.window_day<>$7 or not coalesce(m.complete,${overall ? '' : 'b.complete,'}false) then 'partial'
        else 'complete' end as coverage,
      p.collected_at updated_at, p.covered_from::float8, f.wallet is not null following,
      coalesce(not f.paused,false) copying, m.sample, m.last_activity, m.metrics
    from integration.polymarket_recommendation_profile p
    full join favorites f on p.wallet=f.wallet
    left join scoped m on m.wallet=p.wallet
    ${overall ? '' : 'left join baseline b on b.wallet=p.wallet'}
  )
`;
}

// Seek to the next distinct dimension in the scope index instead of reading every trader's row.
function choiceScope(field: 'sport' | 'league' | 'market', scope: string) {
  const firstAfter = (cursor: string) => `
    select ${field} value, ${field}_label label from integration.polymarket_recommendation_metric
    where days=$1 and category=$2 and ${scope} and ${field} > ${cursor}
    order by ${field}, wallet limit 1`;
  return `${field}_choices(value,label) as (
    (${firstAfter("''")})
    union all
    select next.* from ${field}_choices previous
    cross join lateral (${firstAfter('previous.value')}) next
  )`;
}

function argumentsFor(
  filters: RecommendationFilters,
  favorites: PolymarketFavorite[],
  now: number,
) {
  return [
    filters.days,
    filters.category,
    filters.sport,
    filters.league,
    filters.market,
    JSON.stringify(
      favorites.map((favorite) => ({
        wallet: favorite.proxyWallet.toLowerCase(),
        name: favorite.userName,
        paused: favorite.tipsPaused ?? false,
      })),
    ),
    Math.floor(now / (daySeconds * 1000)),
  ];
}

function itemOf({ updated_at, covered_from, ...row }: ProfileRow): RecommendationItem {
  return {
    ...row,
    updatedAt: updated_at ? new Date(updated_at).toISOString() : null,
    coveredFrom: covered_from,
  };
}

export function createPolymarketRecommendationStore(database: Database) {
  async function seed(signal?: AbortSignal) {
    signal?.throwIfAborted();
    const client = await database.pool.connect();
    try {
      await client.query('BEGIN');
      // Read one stable leaderboard snapshot in small batches. A cold lookup
      // of every source key in one command can exceed the collection deadline.
      await client.query(`
        declare recommendation_sources no scroll cursor for
        with windows as materialized (
          select unnest(ranking_source_keys) source_key,
            case time_period when 'WEEK' then 1 when 'MONTH' then 2 else 3 end priority
          from integration.polymarket_series
          where category in ('OVERALL','SPORTS','ESPORTS') and time_period in ('WEEK','MONTH','ALL')
        )
        select t.proxy_wallet wallet, t.user_name, w.priority, t.rank::int rank
        from windows w cross join lateral (
          select proxy_wallet, user_name, rank from integration.polymarket_trader
          where source_key=w.source_key limit 1
        ) t`);
      type Source = { wallet: string; user_name: string; priority: number; rank: number };
      const sources: Source[] = [];
      for (;;) {
        signal?.throwIfAborted();
        const { rows } = await client.query<Source>(
          'fetch forward 500 from recommendation_sources',
        );
        for (const row of rows) {
          if (row.rank <= (row.priority === 3 ? 300 : 1000)) sources.push(row);
        }
        if (rows.length < 500) break;
      }
      await client.query('close recommendation_sources');
      signal?.throwIfAborted();
      // Merge once, preserving the priority of favorites across all batches.
      await client.query(
        `with candidates as (
        select wallet,user_name,priority*10000+rank as priority
        from jsonb_to_recordset($1::jsonb) as r(wallet text,user_name text,priority int,rank int)
        union all
        select proxy_wallet, user_name, 0 from integration.polymarket_favorite
      ), newest as (
        select distinct on (wallet) wallet, user_name, priority from candidates
        order by wallet, priority, (user_name=''), user_name
      )
      insert into integration.polymarket_recommendation_profile (wallet,user_name,source_priority)
      select wallet,user_name,priority from newest
      on conflict(wallet) do update set
        user_name=coalesce(nullif(excluded.user_name,''), polymarket_recommendation_profile.user_name),
        source_priority=excluded.source_priority
      where polymarket_recommendation_profile.source_priority<>excluded.source_priority
         or (excluded.user_name<>'' and polymarket_recommendation_profile.user_name<>excluded.user_name)`,
        [JSON.stringify(sources)],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async function requestWallet(wallet: string, name = '') {
    const result = await database.pool.query(
      `insert into integration.polymarket_recommendation_profile (wallet,user_name,requested_at)
       values ($1,$2,now())
       on conflict(wallet) do update set requested_at=now(),
         next_check_at=least(now(),polymarket_recommendation_profile.next_check_at)
       where (polymarket_recommendation_profile.requested_at is null or
              polymarket_recommendation_profile.requested_at < now()-interval '10 minutes')
         and (polymarket_recommendation_profile.attempted_at is null or
              polymarket_recommendation_profile.attempted_at < now()-interval '10 minutes')`,
      [wallet, name],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async function claim(limit: number): Promise<Claim[]> {
    const result = await database.pool.query<{ wallet: string; attempted_at: string }>(
      `with due as (
        select wallet from integration.polymarket_recommendation_profile
        where next_check_at<=now()
        order by
          coalesce(requested_at > coalesce(attempted_at,'-infinity'::timestamptz), false) desc,
          source_priority=0 desc, (collected_at is not null), source_priority, next_check_at, wallet
        for update skip locked limit $1
      )
      update integration.polymarket_recommendation_profile p
        set attempted_at=now(), next_check_at=now()+interval '5 minutes'
      from due where p.wallet=due.wallet
      returning p.wallet,p.attempted_at::text`,
      [limit],
    );
    return result.rows.map((row) => ({ wallet: row.wallet, attemptedAt: row.attempted_at }));
  }

  async function save(
    task: Claim,
    data: {
      name: string;
      now: number;
      coveredFrom: number | null;
      metrics: RecommendationMetricRow[];
      markets: Map<string, RecommendationClassification>;
    },
  ) {
    const client = await database.pool.connect();
    try {
      await client.query('begin');
      const landed = await client.query(
        `update integration.polymarket_recommendation_profile
          set user_name=coalesce(nullif($3,''),user_name),
              collected_at=to_timestamp($4), window_day=$5, covered_from=$6, coverage=$7,
              next_check_at=now()+case when source_priority=0 then interval '4 hours' else interval '12 hours' end
          where wallet=$1 and attempted_at=$2::timestamptz
            and next_check_at=attempted_at+interval '5 minutes'`,
        [
          task.wallet,
          task.attemptedAt,
          data.name.slice(0, 200),
          data.now / 1000,
          Math.floor(data.now / (daySeconds * 1000)),
          data.coveredFrom,
          data.metrics.every(({ complete }) => complete) ? 'complete' : 'partial',
        ],
      );
      if (landed.rowCount) {
        await client.query(
          'delete from integration.polymarket_recommendation_metric where wallet=$1',
          [task.wallet],
        );
        // Bound JSON parsing and statement time, keeping every metric in the same transaction.
        for (let offset = 0; offset < data.metrics.length; offset += 250) {
          await client.query(
            `insert into integration.polymarket_recommendation_metric
             (wallet,days,category,sport,league,market,sport_label,league_label,market_label,
              complete,sample,last_activity,metrics)
           select $1, days, category, sport, league, market, "sportLabel", "leagueLabel", "marketLabel",
                complete,(metrics->>'positions')::int,(metrics->>'lastActivity')::bigint,metrics
           from jsonb_to_recordset($2::jsonb) as x(days int, category text, sport text, league text,
                 market text, "sportLabel" text, "leagueLabel" text, "marketLabel" text,
                 complete boolean, metrics jsonb)`,
            [task.wallet, JSON.stringify(data.metrics.slice(offset, offset + 250))],
          );
        }
        await client.query(
          `insert into integration.polymarket_recommendation_market (token,classification)
           select token, classification
           from jsonb_to_recordset($1::jsonb) as m(token text, classification jsonb)
           order by token
           on conflict (token) do update set classification=excluded.classification, observed_at=now()
           where polymarket_recommendation_market.classification is distinct from excluded.classification`,
          [
            JSON.stringify(
              [...data.markets].map(([token, classification]) => ({ token, classification })),
            ),
          ],
        );
      }
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
  }

  async function defer(task: Claim, until: number) {
    // Leave coverage, source data and collected_at untouched. Match the lease,
    // including its deadline, so a stale pass cannot move a newer refresh.
    await database.pool.query(
      `update integration.polymarket_recommendation_profile
       set next_check_at=greatest(now()+interval '1 second',to_timestamp($3::float8/1000))
       where wallet=$1 and attempted_at=$2::timestamptz
         and next_check_at=attempted_at+interval '5 minutes'`,
      [task.wallet, task.attemptedAt, until],
    );
  }

  async function fail(task: Claim) {
    await database.pool.query(
      `update integration.polymarket_recommendation_profile
       set coverage='failed', next_check_at=now()+case when collected_at is null
                                    then interval '15 minutes' else interval '1 hour' end
       where wallet=$1 and attempted_at=$2::timestamptz
         and next_check_at=attempted_at+interval '5 minutes'`,
      [task.wallet, task.attemptedAt],
    );
  }

  async function list(
    filters: RecommendationListQuery,
    favorites: PolymarketFavorite[],
    now = Date.now(),
  ) {
    const args = argumentsFor(filters, favorites, now);
    const [result, choices] = await Promise.all([
      database.pool.query<{
        total: number;
        items: ProfileRow[];
        candidates: number;
        complete: number;
        partial: number;
        failed: number;
        pending: number;
        last_update: Date | null;
      }>(
        scopedProfiles(filters) +
          `,
        filtered as (
          select * from profiles
          where ($8='' or strpos(lower(name),$8)>0 or strpos(wallet,$8)>0)
            and ($9<>'following' or following)
            and ($9<>'eligible' or (
              coverage='complete' and sample >= $10 and (metrics->>'units')::numeric>0
              and (metrics->>'profit')::numeric>0))
            and ($9='eligible' or $10=0 or sample >= $10)
            and ($11::bigint=0 or last_activity >= $11::bigint)
            and ($2='OVERALL' and $3='' and $4='' and $5='' or metrics is not null
                or $8<>'' or $9='following')
        ), page as (
          select wallet,name,coverage,updated_at,covered_from,following,copying,metrics,
                 row_number() over (order by ${orderings[filters.sort]}, wallet) position
          from filtered
          order by ${orderings[filters.sort]}, wallet limit $12 offset $13
        )
        select
          (select count(*)::int from filtered) as total,
          (select coalesce(jsonb_agg(to_jsonb(page)-'position' order by position),'[]') from page) items,
          count(*)::int candidates,
          count(*) filter(where coverage='complete')::int complete,
          count(*) filter(where coverage='partial')::int partial,
          count(*) filter(where coverage='failed')::int failed,
          count(*) filter(where coverage='pending')::int pending,
          max(updated_at) last_update
        from profiles`,
        [
          ...args,
          filters.q.toLocaleLowerCase(),
          filters.view,
          filters.minPositions,
          filters.activeDays ? Math.floor(now / 1000) - filters.activeDays * daySeconds : 0,
          filters.limit,
          (filters.page - 1) * filters.limit,
        ],
      ),
      database.pool.query<{ kind: 'sports' | 'leagues' | 'markets'; value: string; label: string }>(
        `with recursive
           ${choiceScope('sport', "league='' and market=''")},
           ${choiceScope('league', "sport=$3 and market=''")},
           ${choiceScope('market', 'sport=$3 and league=$4')}
         select * from (
           select 'sports' kind, value,label from sport_choices
           union all select 'leagues',value,label from league_choices
           union all select 'markets',value,label from market_choices
         ) options order by kind,label,value`,
        args.slice(0, 4),
      ),
    ]);
    const row = result.rows[0]!;
    const options = {
      sports: [] as { value: string; label: string }[],
      leagues: [] as { value: string; label: string }[],
      markets: [] as { value: string; label: string }[],
    };
    for (const choice of choices.rows)
      options[choice.kind].push({ value: choice.value, label: choice.label });
    return {
      items: row.items.map(itemOf),
      total: row.total,
      page: filters.page,
      coverage: {
        candidates: row.candidates,
        complete: row.complete,
        partial: row.partial,
        failed: row.failed,
        pending: row.pending,
        lastUpdate: row.last_update?.toISOString() ?? null,
      },
      options,
    };
  }

  async function compare(
    filters: RecommendationFilters,
    favorites: PolymarketFavorite[],
    wallets: string[],
    now: number,
  ) {
    const result = await database.pool.query<ProfileRow>(
      scopedProfiles(filters, true) +
        `
       select wallet,name,coverage,updated_at,covered_from,following,copying,metrics
         from profiles where wallet=any($8::text[]) order by array_position($8::text[],wallet)`,
      [...argumentsFor(filters, favorites, now), wallets],
    );
    return result.rows.map(itemOf);
  }

  async function classifyMarkets(tokens: string[]) {
    const result = await database.pool.query<{
      token: string;
      classification: RecommendationClassification;
    }>(
      'select token,classification from integration.polymarket_recommendation_market where token=any($1::text[])',
      [tokens],
    );
    return new Map(result.rows.map(({ token, classification }) => [token, classification]));
  }

  return { seed, requestWallet, claim, save, defer, fail, list, compare, classifyMarkets };
}

export type PolymarketRecommendationStore = ReturnType<typeof createPolymarketRecommendationStore>;
