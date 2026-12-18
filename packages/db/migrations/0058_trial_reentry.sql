-- The first visit keeps its timestamps, JSON and balance. A later visit has
-- its own immutable number on the same outcome, including in the fact cache.
-- Stop the old trial worker before migrating: its three-column upsert is obsolete.
ALTER TABLE integration.polymarket_trial_pick
  ADD COLUMN cycle integer NOT NULL DEFAULT 1
  CHECK (cycle > 0 AND cycle = coalesce((data->>'cycle')::integer,1));
--> statement-breakpoint
ALTER TABLE integration.trial_pick_fact
  DROP CONSTRAINT trial_pick_fact_user_id_wallet_token_fkey,
  DROP CONSTRAINT trial_pick_fact_pkey,
  ADD COLUMN cycle integer NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE integration.polymarket_trial_pick
  DROP CONSTRAINT polymarket_trial_pick_pkey,
  ADD PRIMARY KEY(user_id,wallet,token,cycle);
--> statement-breakpoint
CREATE UNIQUE INDEX trial_one_active_pick ON integration.polymarket_trial_pick(user_id,wallet,token)
  WHERE stage IN ('queue','open');
--> statement-breakpoint
ALTER TABLE integration.trial_pick_fact
  ADD PRIMARY KEY(user_id,wallet,token,cycle),
  ADD FOREIGN KEY(user_id,wallet,token,cycle)
    REFERENCES integration.polymarket_trial_pick(user_id,wallet,token,cycle)
    ON DELETE CASCADE ON UPDATE CASCADE;
--> statement-breakpoint
CREATE OR REPLACE VIEW integration.trial_pick_fields AS
SELECT p.user_id, p.wallet, p.token, p.stage, p.opened_at, p.settled_at,
  x.category, x.name, x.at, x.start AS event_start, x.pnl, x.stake, x.fees, x.odd,
  x.stake+x."entryFee" AS basis,
  coalesce(x.received,0)-x.stake-x.fees AS delta,
  CASE WHEN p.stage<>'queue' AND x.price>0 THEN
    100*((x.stake+x."entryFee")/nullif(x.stake*x.odd,0)-x.price) END AS copy_cost,
  CASE WHEN p.stage<>'queue' AND x.price>0 THEN (x.at-x.signal)/1000.0 END AS delay,
  p.stage<>'queue' AND x.price>0 AND x.odd>0 AS copied,
  CASE WHEN p.stage='open' THEN (x."exitQuote"->>'at')::bigint END AS quote_at,
  CASE WHEN p.stage='open' THEN (x."exitQuote"->>'proceeds')::numeric END AS proceeds,
  CASE WHEN x.slug ~ '^btc-updown-5m-[0-9]{10}$' THEN x.slug END AS btc_slug,
  coalesce(x.slug,'')='' AND x.category IN ('Bitcoin','Outros mercados') AS infer_round, p.cycle
FROM integration.polymarket_trial_pick p
CROSS JOIN LATERAL jsonb_to_record(p.data) AS x(
  category text, name text, at bigint, start text, pnl numeric, stake numeric,
  fees numeric, odd numeric, "entryFee" numeric, received numeric, price numeric,
  signal bigint, "exitQuote" jsonb, slug text);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION integration.sync_trial_pick_fact() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO integration.trial_pick_fact AS f
    SELECT * FROM integration.trial_pick_fields
    WHERE user_id=NEW.user_id AND wallet=NEW.wallet AND token=NEW.token AND cycle=NEW.cycle
  ON CONFLICT (user_id,wallet,token,cycle) DO UPDATE SET
    (stage,opened_at,settled_at,category,name,at,event_start,pnl,stake,fees,odd,
     basis,delta,copy_cost,delay,copied,quote_at,proceeds,btc_slug,infer_round)
    = (excluded.stage,excluded.opened_at,excluded.settled_at,excluded.category,
       excluded.name,excluded.at,excluded.event_start,excluded.pnl,excluded.stake,
       excluded.fees,excluded.odd,excluded.basis,excluded.delta,excluded.copy_cost,
       excluded.delay,excluded.copied,excluded.quote_at,excluded.proceeds,
       excluded.btc_slug,excluded.infer_round)
  WHERE f IS DISTINCT FROM excluded;
  RETURN NULL;
END $$;
--> statement-breakpoint
ANALYZE integration.trial_pick_fact;
