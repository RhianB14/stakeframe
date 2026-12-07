CREATE TABLE IF NOT EXISTS integration.polymarket_paper_executor (
  user_id text PRIMARY KEY REFERENCES auth."user"(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  last_seen_at timestamptz
);
