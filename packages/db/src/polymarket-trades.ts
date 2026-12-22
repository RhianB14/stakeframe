import { type Database } from './index.js';
import { type PolymarketTrade, type PolymarketTradeAlertMode } from '@stakeframe/shared';

export function createPolymarketTradeStore(database: Database) {
  return {
    async alertPreference(organizationId: string, userId: string) {
      return (
        await database.pool.query<{ mode: PolymarketTradeAlertMode; updated_at: Date }>(
          'select mode, updated_at from integration.polymarket_trade_alert_preference where organization_id=$1 and user_id=$2',
          [organizationId, userId],
        )
      ).rows[0];
    },
    async setAlertMode(organizationId: string, userId: string, mode: PolymarketTradeAlertMode) {
      await database.pool.query(
        `insert into integration.polymarket_trade_alert_preference(organization_id,user_id,mode) values($1,$2,$3)
         on conflict(organization_id,user_id) do update set mode=excluded.mode,updated_at=now()
         where integration.polymarket_trade_alert_preference.mode is distinct from excluded.mode`,
        [organizationId, userId, mode],
      );
      return { mode };
    },
    async claimDelivery(input: {
      organizationId: string;
      userId: string;
      trade: Pick<PolymarketTrade, 'id' | 'wallet' | 'tokenId'>;
      since: Date;
      allowInitial?: boolean;
      mode: PolymarketTradeAlertMode;
    }) {
      const { organizationId, userId, trade, mode } = input;
      const client = await database.pool.connect();
      try {
        await client.query('BEGIN');
        const positionKey = JSON.stringify([organizationId, userId, trade.wallet, trade.tokenId]);
        await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [positionKey]);
        const result = await client.query<{
          total: number;
          average_price: number;
          reinforcement: boolean;
        }>(
          `with buys as (
             select f.source_key, f.occurred_at,
                    (f.payload->>'price')::numeric as price,
                    (f.payload->>'quantity')::numeric as quantity
             from integration.polymarket_trade_feed f
             where f.wallet=$5 and f.payload->>'tokenId'=$6 and f.occurred_at >= $7
               and f.payload->>'side'='BUY'
           ), accumulated as (
             select source_key, occurred_at,
                    sum(price * quantity) over sequence as total,
                    sum(quantity) over sequence as quantity
             from buys
             window sequence as (order by occurred_at, source_key rows unbounded preceding)
           ), previous as (
             select a.* from accumulated a
             join integration.polymarket_trade_delivery d using(source_key)
             where d.organization_id=$1 and d.user_id=$2
             order by a.occurred_at desc, a.source_key desc limit 1
           ), candidate as (
             select a.total, (a.total / nullif(a.quantity,0)) as average_price,
                    previous.source_key is not null as reinforcement
             from accumulated a
             left join previous on true
             join integration.polymarket_trade_alert_preference p
               on p.organization_id=$1 and p.user_id=$2 and p.mode=$4 and p.mode<>'off'
             where a.source_key=$3 and a.total>0
               and ((previous.source_key is null and $8::boolean) or (
                 (a.occurred_at,a.source_key) > (previous.occurred_at,previous.source_key)
                 and a.total >= previous.total * 2
               ))
           ), claimed as (
             insert into integration.polymarket_trade_delivery(organization_id,user_id,source_key)
             select $1,$2,$3 from candidate on conflict do nothing returning source_key
           )
           select c.total::float8,c.average_price::float8,c.reinforcement
           from candidate c cross join claimed`,
          [
            organizationId,
            userId,
            trade.id,
            mode,
            trade.wallet,
            trade.tokenId,
            input.since,
            input.allowInitial ?? true,
          ],
        );
        await client.query('COMMIT');
        return result.rows[0] ?? null;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },
    async completeDelivery(
      organizationId: string,
      userId: string,
      tradeId: string,
      delivered: boolean,
    ) {
      await database.pool.query(
        "update integration.polymarket_trade_delivery set state=$4 where organization_id=$1 and user_id=$2 and source_key=$3 and state='claimed'",
        [organizationId, userId, tradeId, delivered ? 'sent' : 'unconfirmed'],
      );
    },

    async recordTipDecision(
      organizationId: string,
      userId: string,
      sourceKey: string,
      reason: 'exposure' | 'quiet_hours',
    ) {
      await database.pool.query(
        `insert into integration.polymarket_tip_decision(organization_id,user_id,source_key,reason)
         values($1,$2,$3,$4) on conflict do nothing`,
        [organizationId, userId, sourceKey, reason],
      );
    },
    async tipDeliveries(organizationId: string, userId: string) {
      const result = await database.pool.query<{
        id: string;
        market: string;
        at: Date;
        status: 'sent' | 'unconfirmed' | 'claimed' | 'exposure' | 'quiet_hours' | 'daily_limit';
      }>(
        `with events as (
           select source_key, claimed_at as at, state as status
           from integration.polymarket_trade_delivery where organization_id=$1 and user_id=$2
           union all
           select d.source_key, d.detected_at, d.reason
           from integration.polymarket_tip_decision d where d.organization_id=$1 and d.user_id=$2
             and not exists (select 1 from integration.polymarket_trade_delivery t
                where t.organization_id=d.organization_id and t.user_id=d.user_id and t.source_key=d.source_key)
         ), visible as (
           (select * from events order by at desc limit 20)
           union
           (select * from events where status='sent' order by at desc limit 1)
         )
         select e.source_key as id, coalesce(f.payload->>'market','Mercado indisponível') as market,
                e.at, e.status from visible e
         left join lateral (select payload from integration.polymarket_trade_feed
                            where source_key=e.source_key limit 1) f on true
         order by at desc`,
        [organizationId, userId],
      );
      return result.rows.map((row) => ({ ...row, at: row.at.toISOString() }));
    },
    async cursor(wallet: string) {
      const row = (
        await database.pool.query<{ synced_through: Date }>(
          'select synced_through from integration.polymarket_trade_sync where wallet=$1',
          [wallet],
        )
      ).rows[0];
      return row ? Math.floor(row.synced_through.getTime() / 1000) : null;
    },
    async record(wallet: string, through: number, trades: PolymarketTrade[]) {
      const client = await database.pool.connect();
      try {
        await client.query('BEGIN');
        if (trades.length) {
          await client.query(
            `insert into integration.polymarket_trade_feed (wallet, source_key, occurred_at, payload)
             select $1, item->>'id', to_timestamp((item->>'timestamp')::bigint), item
               from jsonb_array_elements($2::jsonb) item
             on conflict (wallet, source_key) do nothing`,
            [wallet, JSON.stringify(trades)],
          );
        }
        await client.query(
          `insert into integration.polymarket_trade_sync(wallet,synced_through) values($1,to_timestamp($2))
           on conflict(wallet) do update set synced_through=greatest(integration.polymarket_trade_sync.synced_through,
             excluded.synced_through), synced_at=now()`,
          [wallet, through],
        );
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },
    async recent(wallets: string[]) {
      // Use the wallet/time index for both limits. The global top 250 cannot
      // include a trade outside its own wallet's top 250. Likewise, taking
      // the last 100 buys before trimming older dates preserves the sample
      // because every expired buy sorts after every in-window buy.
      const [trades, sync] = await Promise.all([
        database.pool.query<{
          payload: PolymarketTrade;
          exposure: { multiple: number; sample: number } | null;
        }>(
          `with recent as (
             select r.* from (select distinct unnest($1::text[]) as wallet) w
             cross join lateral (
               select * from integration.polymarket_trade_feed f where f.wallet=w.wallet
               order by f.occurred_at desc, f.source_key desc limit 250
             ) r
             order by occurred_at desc, source_key desc limit 250
           )
           select recent.payload, case when base.sample >= 10 and base.average > 0 then
             jsonb_build_object('sample', base.sample, 'multiple',
               ((recent.payload->>'price')::numeric * (recent.payload->>'quantity')::numeric) / base.average)
           end as exposure
           from recent left join lateral (
             select count(*) as sample, avg(stake) as average from (
               select prior.occurred_at, (prior.payload->>'price')::numeric * (prior.payload->>'quantity')::numeric as stake
               from integration.polymarket_trade_feed prior
               where prior.wallet=recent.wallet and prior.occurred_at < recent.occurred_at
                 and recent.payload->>'side'='BUY'
                 and prior.payload @> '{"side":"BUY"}'::jsonb
               order by prior.occurred_at desc, prior.source_key desc limit 100
             ) history where history.occurred_at >= recent.occurred_at - interval '30 days'
           ) base on true
           order by recent.occurred_at desc, recent.source_key desc`,
          [wallets],
        ),
        database.pool.query<{ synced_at: Date | null }>(
          'select min(s.synced_through) as synced_at from unnest($1::text[]) w(wallet) left join integration.polymarket_trade_sync s using(wallet) having count(*)=count(s.synced_through)',
          [wallets],
        ),
      ]);
      return {
        trades: trades.rows.map((row) => ({ ...row.payload, exposure: row.exposure })),
        updatedAt: sync.rows[0]?.synced_at?.toISOString() ?? null,
      };
    },
  };
}
export type PolymarketTradeStore = ReturnType<typeof createPolymarketTradeStore>;
