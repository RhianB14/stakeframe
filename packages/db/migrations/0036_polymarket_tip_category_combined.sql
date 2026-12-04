ALTER TABLE integration.polymarket_favorite
  DROP CONSTRAINT IF EXISTS polymarket_favorite_tip_category_check,
  ADD CONSTRAINT polymarket_favorite_tip_category_check
    CHECK (tip_category IN ('ALL', 'SPORTS', 'ESPORTS', 'SPORTS_AND_ESPORTS')),
  ADD COLUMN IF NOT EXISTS tips_paused boolean NOT NULL DEFAULT false;
