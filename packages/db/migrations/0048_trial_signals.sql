-- An eligibility observation is independent of the simulated purchase. A queue
-- timeout must not remove the audit trail. Previous observations are recoverable
-- only for the entries and queued items still present at migration time.
CREATE TABLE integration.polymarket_trial_signal (
  user_id text NOT NULL REFERENCES integration.polymarket_trial(user_id) ON DELETE CASCADE,
  wallet text NOT NULL,
  token text NOT NULL,
  signal_at bigint NOT NULL,
  signal_id text NOT NULL,
  stage text NOT NULL CHECK (stage IN ('queued','entered','skipped','repeat')),
  detail jsonb NOT NULL CHECK (jsonb_typeof(detail)='object'),
  PRIMARY KEY(user_id, wallet, token, signal_id)
);
--> statement-breakpoint
CREATE INDEX trial_signal_by_tipster ON integration.polymarket_trial_signal (user_id, wallet, signal_at DESC);
--> statement-breakpoint
INSERT INTO integration.polymarket_trial_signal(user_id,wallet,token,signal_at,signal_id,stage,detail)
SELECT user_id,wallet,token,(data->>'signal')::bigint,data->>'signal',
       CASE WHEN stage='queue' THEN 'queued' ELSE 'entered' END,
       jsonb_build_object('market',data->>'market','side',data->>'side','price',data->'price',
           'category',data->>'category','at',data->'at','odd',data->'odd','legacy',true)
FROM integration.polymarket_trial_pick WHERE data->>'signal' IS NOT NULL;
