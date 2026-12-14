-- Only the unfiltered baseline needs coverage for every wallet in a period.
-- Keep the large performance curves out of the index. On an existing large
-- installation, prebuild this index concurrently and verify it before migration.
CREATE INDEX IF NOT EXISTS polymarket_recommendation_coverage_idx
  ON integration.polymarket_recommendation_metric (days, wallet) INCLUDE (complete)
  WHERE category='OVERALL' AND sport='' AND league='' AND market='';
