ALTER TABLE integration.polymarket_paper_telegram_delivery
  ADD COLUMN delivery_state text NOT NULL DEFAULT 'sent'
    CHECK (delivery_state IN ('pending', 'sending', 'sent', 'failed', 'unconfirmed')),
  ADD COLUMN chat_id bigint,
  ADD COLUMN message_text text,
  ADD COLUMN attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN next_attempt_at timestamptz NOT NULL DEFAULT now();
