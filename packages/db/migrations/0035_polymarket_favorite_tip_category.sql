ALTER TABLE integration.polymarket_favorite
  ADD COLUMN IF NOT EXISTS tip_category text NOT NULL DEFAULT 'ALL'
  CHECK (tip_category IN ('ALL', 'SPORTS', 'ESPORTS'));
