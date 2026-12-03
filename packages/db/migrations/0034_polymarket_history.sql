CREATE TABLE IF NOT EXISTS integration.polymarket_position_snapshot (
  wallet text PRIMARY KEY,
  pages jsonb NOT NULL,
  complete boolean NOT NULL,
  refreshed_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS integration.polymarket_tip_decision (
  organization_id uuid NOT NULL,
  user_id text NOT NULL,
  source_key text NOT NULL,
  reason text NOT NULL CHECK (reason IN ('exposure', 'quiet_hours', 'daily_limit')),
  detected_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, user_id, source_key),
  FOREIGN KEY (organization_id, user_id) REFERENCES core.membership ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS polymarket_trade_feed_source
  ON integration.polymarket_trade_feed(source_key);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS integration.polymarket_position_demand (
  wallet text PRIMARY KEY,
  views bigint NOT NULL DEFAULT 1,
  viewed_at timestamptz NOT NULL DEFAULT now()
);
