CREATE TABLE IF NOT EXISTS integration.polymarket_paper_telegram_delivery (
  user_id text NOT NULL REFERENCES auth."user"(id) ON DELETE CASCADE,
  event_key text NOT NULL,
  claimed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, event_key)
);
