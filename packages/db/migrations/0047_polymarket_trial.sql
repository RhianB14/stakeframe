-- Opt-in cohort. No trading keys, ledger postings or dependency on real favorites.
CREATE TABLE integration.polymarket_trial (
  user_id text PRIMARY KEY REFERENCES auth."user"(id) ON DELETE CASCADE,
  roster jsonb NOT NULL CHECK (jsonb_typeof(roster)='array' AND jsonb_array_length(roster)>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  feed_at bigint NOT NULL DEFAULT 0,
  last_report bigint NOT NULL DEFAULT 0,
  heartbeat timestamptz,
  missed_windows integer NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE integration.polymarket_trial_pick (
  user_id text NOT NULL REFERENCES integration.polymarket_trial(user_id) ON DELETE CASCADE,
  wallet text NOT NULL,
  token text NOT NULL,
  data jsonb NOT NULL,
  stage text NOT NULL CHECK (stage IN ('queue','open','closed')),
  checked_at timestamptz NOT NULL DEFAULT now(),
  opened_at timestamptz,
  settled_at timestamptz,
  PRIMARY KEY(user_id,wallet,token)
);
--> statement-breakpoint
CREATE INDEX trial_due ON integration.polymarket_trial_pick(user_id,stage,checked_at);
--> statement-breakpoint
CREATE INDEX trial_entry ON integration.polymarket_trial_pick(user_id,opened_at);
--> statement-breakpoint
CREATE INDEX trial_settle ON integration.polymarket_trial_pick(user_id,settled_at);
