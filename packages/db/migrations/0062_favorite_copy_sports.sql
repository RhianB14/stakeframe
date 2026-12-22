-- NULL preserves unrestricted copying for existing favorites. An empty list is never "all".
ALTER TABLE integration.polymarket_favorite
  ALTER COLUMN tips_paused SET DEFAULT true,
  ADD COLUMN IF NOT EXISTS alerts_paused boolean,
  ADD COLUMN IF NOT EXISTS copy_sports text[],
  DROP CONSTRAINT IF EXISTS polymarket_favorite_copy_sports_valid,
  ADD CONSTRAINT polymarket_favorite_copy_sports_valid CHECK (
    copy_sports IS NULL OR (
      cardinality(copy_sports) BETWEEN 1 AND 18
      AND array_ndims(copy_sports) = 1
      AND array_position(copy_sports, NULL) IS NULL
      AND copy_sports <@ ARRAY[
        'football', 'basketball', 'tennis', 'american-football', 'hockey', 'baseball',
        'mma', 'boxing', 'cricket', 'rugby', 'chess', 'darts', 'motorsport',
        'cs2', 'dota', 'lol', 'valorant', 'other-esports'
      ]::text[]
    )
  );--> statement-breakpoint

-- Only rows from before the split need a value. A replay must never reset
-- a user's independent Telegram preference to the current copy setting.
UPDATE integration.polymarket_favorite SET alerts_paused = tips_paused
WHERE alerts_paused IS NULL;--> statement-breakpoint

ALTER TABLE integration.polymarket_favorite
  ALTER COLUMN alerts_paused SET DEFAULT true,
  ALTER COLUMN alerts_paused SET NOT NULL;
