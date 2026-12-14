-- Daily immutable selection. Only the virtual session owns its snapshots.
CREATE TABLE integration.polymarket_trial_cohort (
 user_id text NOT NULL REFERENCES integration.polymarket_trial(user_id) ON DELETE CASCADE,
 cutoff date NOT NULL,
 snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot)='object'),
 PRIMARY KEY(user_id,cutoff)
);
--> statement-breakpoint
ALTER TABLE integration.polymarket_paper_telegram_delivery
 ADD COLUMN trial_created bigint,
 ADD COLUMN trial_window bigint,
 ADD COLUMN trial_part integer;
