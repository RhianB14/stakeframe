-- Keep the rolling decline counts and the audit cursor off the (much larger)
-- feed of repeated signals. No stored decisions, prices or balances change.
CREATE INDEX trial_skipped_reason_time
  ON integration.polymarket_trial_signal (user_id, (detail->>'reason'), signal_at)
  WHERE stage = 'skipped';
--> statement-breakpoint
CREATE INDEX trial_capital_quotes
  ON integration.polymarket_trial_signal (user_id, wallet, signal_at)
  WHERE stage IN ('entered','skipped') AND detail ? 'capital';
