ALTER TABLE finance.settings ADD COLUMN daily_limit_percent numeric(5,2)
  CONSTRAINT settings_daily_limit_range CHECK (daily_limit_percent > 0 AND daily_limit_percent <= 100);
