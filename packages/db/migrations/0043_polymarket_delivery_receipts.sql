ALTER TABLE integration.polymarket_paper_telegram_delivery
  ADD COLUMN event_kind text CHECK (event_kind IN ('entry','close','sale','hourly','daily','test')),
  ADD COLUMN position_order_id text,
  ADD COLUMN updated_at timestamptz,
  ADD COLUMN telegram_message_id bigint,
  ADD COLUMN issue_code text;

CREATE INDEX polymarket_receipt_recent ON integration.polymarket_paper_telegram_delivery
  (user_id, claimed_at DESC, event_key DESC);
CREATE INDEX polymarket_receipt_position ON integration.polymarket_paper_telegram_delivery
  (user_id, position_order_id, claimed_at DESC) WHERE position_order_id IS NOT NULL;
