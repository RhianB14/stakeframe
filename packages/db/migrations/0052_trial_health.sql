-- Independent observations of the simulation only. No order or account data.
CREATE TABLE integration.polymarket_trial_cycle (
  user_id text NOT NULL REFERENCES integration.polymarket_trial(user_id) ON DELETE CASCADE,
  sampled_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  outcome text NOT NULL CHECK (outcome IN ('ok','cursor','pagination','both','feed','timeout','processing')),
  elapsed_ms integer NOT NULL CHECK (elapsed_ms >= 0),
  pages integer NOT NULL CHECK (pages BETWEEN 0 AND 18),
  metadata_failures integer NOT NULL CHECK (metadata_failures >= 0),
  book_failures integer NOT NULL CHECK (book_failures >= 0),
  report_failed boolean NOT NULL,
  backup text CHECK (backup IN ('ready','running','failed','overdue')),
  cpu_pct real, ram_pct real, disk_pct real,
  PRIMARY KEY (user_id, sampled_at)
);
