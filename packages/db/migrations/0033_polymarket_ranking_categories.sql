ALTER TABLE integration.polymarket_trader
  DROP CONSTRAINT polymarket_trader_category_check,
  ADD CONSTRAINT polymarket_trader_category_check CHECK (category IN ('OVERALL', 'SPORTS', 'ESPORTS'));
--> statement-breakpoint
ALTER TABLE integration.polymarket_series
  DROP CONSTRAINT polymarket_series_category_check,
  ADD CONSTRAINT polymarket_series_category_check CHECK (category IN ('OVERALL', 'SPORTS', 'ESPORTS'));
--> statement-breakpoint
ALTER TABLE integration.polymarket_series
  ADD COLUMN IF NOT EXISTS ranking_source_keys text[];
