-- Public, rebuildable list data. The worker fills this table in small batches.
-- A missing revision always falls back to the original metric snapshot.
CREATE TABLE integration.polymarket_recommendation_summary (
  wallet text NOT NULL REFERENCES integration.polymarket_recommendation_profile(wallet) ON DELETE CASCADE,
  days integer NOT NULL CHECK (days IN (14, 30, 60)),
  collected_at timestamptz NOT NULL,
  categories jsonb NOT NULL,
  PRIMARY KEY (days, wallet)
);
