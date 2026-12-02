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
      tradeId: string;
      day: string;
      timezone: string;
      limit: number;
      mode: PolymarketTradeAlertMode;
    }) {
      const client = await database.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
          `polymarket-trade-alert:${input.organizationId}:${input.userId}`,
        ]);
        const result = await client.query(
          `insert into integration.polymarket_trade_delivery(organization_id,user_id,source_key)
           select $1,$2,$3 from integration.polymarket_trade_alert_preference p
           where p.organization_id=$1 and p.user_id=$2 and p.mode=$7 and p.mode<>'off'
             and (select count(*) from integration.polymarket_trade_delivery d
                   where d.organization_id=$1 and d.user_id=$2
                     and (d.claimed_at at time zone $4)::date=$5::date) < $6
           on conflict do nothing`,
          [
            input.organizationId,
            input.userId,
            input.tradeId,
            input.timezone,
            input.day,
            input.limit,
            input.mode,
          ],
        );
        await client.query('COMMIT');
        return result.rowCount === 1;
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
      const [trades, sync] = await Promise.all([
        database.pool.query<{
          payload: PolymarketTrade;
          exposure: { multiple: number; sample: number } | null;
        }>(
          `with recent as (
             select * from integration.polymarket_trade_feed where wallet=any($1::text[])
             order by occurred_at desc, source_key desc limit 250
           )
           select recent.payload, case when base.sample >= 10 and base.average > 0 then
             jsonb_build_object('sample', base.sample, 'multiple',
               ((recent.payload->>'price')::numeric * (recent.payload->>'quantity')::numeric) / base.average)
           end as exposure
           from recent left join lateral (
             select count(*) as sample, avg(stake) as average from (
               select (prior.payload->>'price')::numeric * (prior.payload->>'quantity')::numeric as stake
               from integration.polymarket_trade_feed prior
               where prior.wallet=recent.wallet and prior.occurred_at < recent.occurred_at
                 and prior.occurred_at >= recent.occurred_at - interval '30 days'
                 and prior.payload->>'side'='BUY'
               order by prior.occurred_at desc, prior.source_key desc limit 100
             ) history
           ) base on recent.payload->>'side'='BUY'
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
