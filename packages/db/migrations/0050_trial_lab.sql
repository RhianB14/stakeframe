-- Keep secondary exits and verified BTC round identification bounded. No history rewrite.
CREATE INDEX trial_lab_due ON integration.polymarket_trial_pick(user_id,checked_at)
 WHERE stage='closed' AND data?'lab' AND NOT (data->'lab'?'officialAt');
--> statement-breakpoint
CREATE INDEX trial_btc_token ON integration.polymarket_trial_pick(user_id,token)
 WHERE data->>'slug' ~ '^btc-updown-5m-[0-9]{10}$';
--> statement-breakpoint
CREATE INDEX trial_signal_by_time ON integration.polymarket_trial_signal(user_id,signal_at);
