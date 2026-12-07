ALTER TABLE integration.polymarket_paper_telegram_delivery
  ADD COLUMN IF NOT EXISTS delivery_state text NOT NULL DEFAULT 'sent'
    CHECK (delivery_state IN ('pending', 'sending', 'sent', 'failed', 'unconfirmed')),
  ADD COLUMN IF NOT EXISTS chat_id bigint,
  ADD COLUMN IF NOT EXISTS message_text text,
  ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz NOT NULL DEFAULT now();
