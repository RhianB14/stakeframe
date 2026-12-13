-- A frozen cohort and a bounded inbox, scoped to the existing paper run.
ALTER TABLE integration.polymarket_trial ADD COLUMN clutch jsonb;
--> statement-breakpoint
CREATE TABLE integration.polymarket_trial_clutch (
  user_id text NOT NULL REFERENCES integration.polymarket_trial(user_id) ON DELETE CASCADE,
  strategy text NOT NULL CHECK (strategy IN ('ai','smart','both')),
  signal_id text NOT NULL,
  signal_at bigint NOT NULL,
  token text NOT NULL,
  stage text NOT NULL CHECK (stage IN ('queue','open','closed','skipped')),
  data jsonb NOT NULL CHECK (jsonb_typeof(data)='object'),
  checked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id,strategy,signal_id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX clutch_once ON integration.polymarket_trial_clutch(user_id,strategy,token)
  WHERE stage <> 'skipped';
--> statement-breakpoint
CREATE INDEX clutch_recent ON integration.polymarket_trial_clutch(user_id,signal_at DESC);
--> statement-breakpoint
CREATE INDEX clutch_due ON integration.polymarket_trial_clutch(user_id,stage,checked_at);
