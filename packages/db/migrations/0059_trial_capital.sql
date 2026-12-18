-- One settlement observation per selection, including unfunded signals.
-- No balances, positions or orders are written by the scenario replay.
CREATE TABLE integration.trial_capital_market (
  user_id text NOT NULL REFERENCES integration.polymarket_trial(user_id) ON DELETE CASCADE,
  token text NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT now(),
  payout numeric CHECK (payout BETWEEN 0 AND 1),
  resolved_at timestamptz,
  CHECK ((payout IS NULL) = (resolved_at IS NULL)),
  PRIMARY KEY (user_id,token)
);
--> statement-breakpoint
CREATE INDEX trial_capital_pending ON integration.trial_capital_market(user_id,checked_at,token)
  WHERE resolved_at IS NULL;
