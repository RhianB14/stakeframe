-- Support the exact count of observations used when the monthly series is incomplete.
-- Duplicate keys share B-tree posting lists. This index stores no P&L or user data.
CREATE INDEX IF NOT EXISTS polymarket_trader_monthly_score_idx
  ON integration.polymarket_trader (category, time_period, order_by)
  WHERE category='OVERALL' AND time_period='MONTH' AND order_by='PNL';
