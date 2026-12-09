ALTER TABLE integration.polymarket_paper_telegram_delivery
  ADD COLUMN IF NOT EXISTS event_kind text CHECK (event_kind IN ('entry','close','sale','hourly','daily','test')),
  ADD COLUMN IF NOT EXISTS position_order_id text,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS telegram_message_id bigint,
  ADD COLUMN IF NOT EXISTS issue_code text;

CREATE INDEX IF NOT EXISTS polymarket_receipt_recent ON integration.polymarket_paper_telegram_delivery
  (user_id, claimed_at DESC, event_key DESC);
CREATE INDEX IF NOT EXISTS polymarket_receipt_position ON integration.polymarket_paper_telegram_delivery
  (user_id, position_order_id, claimed_at DESC) WHERE position_order_id IS NOT NULL;
