CREATE TABLE IF NOT EXISTS integration.polymarket_recommendation_profile (
  wallet text PRIMARY KEY CHECK (wallet ~ '^0x[0-9a-f]{40}$'),
  user_name text NOT NULL DEFAULT '',
  source_priority integer NOT NULL DEFAULT 0,
  requested_at timestamptz,
  collected_at timestamptz,
  attempted_at timestamptz,
  next_check_at timestamptz NOT NULL DEFAULT now(),
  window_day integer,
  coverage text NOT NULL DEFAULT 'pending' CHECK (coverage IN ('pending','complete','partial','failed')),
  covered_from bigint
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS polymarket_recommendation_collection_idx
  ON integration.polymarket_recommendation_profile (next_check_at, source_priority, wallet);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS integration.polymarket_recommendation_metric (
  wallet text NOT NULL REFERENCES integration.polymarket_recommendation_profile(wallet) ON DELETE CASCADE,
  days integer NOT NULL CHECK (days IN (14, 30, 60)),
  category text NOT NULL CHECK (category IN ('OVERALL','SPORTS','ESPORTS')),
  sport text NOT NULL,
  league text NOT NULL,
  market text NOT NULL,
  sport_label text NOT NULL,
  league_label text NOT NULL,
  market_label text NOT NULL,
  complete boolean NOT NULL,
  sample integer NOT NULL CHECK (sample >= 0),
  last_activity bigint,
  metrics jsonb NOT NULL,
  PRIMARY KEY (wallet, days, category, sport, league, market)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS polymarket_recommendation_scope_idx
  ON integration.polymarket_recommendation_metric (days, category, sport, league, market, wallet);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS integration.polymarket_recommendation_market (
  token text PRIMARY KEY,
  classification jsonb NOT NULL,
  observed_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
ALTER TABLE integration.polymarket_favorite
  ADD COLUMN IF NOT EXISTS copy_enabled_at timestamptz;
