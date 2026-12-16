-- Recovery belongs to the simulated session and advances with feed_at.
ALTER TABLE integration.polymarket_trial ADD COLUMN IF NOT EXISTS feed_recovery jsonb;
--> statement-breakpoint
ALTER TABLE integration.polymarket_trial_cycle
  ADD COLUMN IF NOT EXISTS repaired integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS unresolved integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS recovery_failed boolean NOT NULL DEFAULT false;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS trial_recovered_signals ON integration.polymarket_trial_signal(user_id, wallet)
 WHERE detail ? 'recovered';
