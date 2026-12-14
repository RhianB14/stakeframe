-- No raw report text, destination or wallet information in the reconciliation.
-- Existing receipts keep their delivery state and remain explicitly unaudited.
ALTER TABLE integration.polymarket_paper_telegram_delivery
 ADD COLUMN IF NOT EXISTS trial_audit jsonb,
 ADD COLUMN IF NOT EXISTS trial_reviewed_at timestamptz;
