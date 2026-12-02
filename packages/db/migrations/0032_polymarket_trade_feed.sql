CREATE TABLE IF NOT EXISTS integration.polymarket_trade_sync (
  wallet text PRIMARY KEY,
  synced_through timestamptz NOT NULL,
  synced_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS integration.polymarket_trade_feed (
  wallet text NOT NULL,
  source_key text NOT NULL,
  occurred_at timestamptz NOT NULL,
  payload jsonb NOT NULL,
  PRIMARY KEY (wallet, source_key)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS polymarket_trade_feed_recent
  ON integration.polymarket_trade_feed (wallet, occurred_at DESC, source_key DESC);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS integration.polymarket_trade_alert_preference (
  organization_id uuid NOT NULL,
  user_id text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('off', 'all', 'above-average')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, user_id),
  FOREIGN KEY (organization_id, user_id) REFERENCES core.membership ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS integration.polymarket_trade_delivery (
  organization_id uuid NOT NULL,
  user_id text NOT NULL,
  source_key text NOT NULL,
  state text NOT NULL DEFAULT 'claimed' CHECK (state IN ('claimed', 'sent', 'unconfirmed')),
  claimed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, user_id, source_key),
  FOREIGN KEY (organization_id, user_id) REFERENCES core.membership ON DELETE CASCADE
);
