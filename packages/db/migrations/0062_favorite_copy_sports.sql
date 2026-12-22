-- NULL preserves unrestricted copying for existing favorites. An empty list is never "all".
ALTER TABLE integration.polymarket_favorite
  ALTER COLUMN tips_paused SET DEFAULT true,
  ADD COLUMN alerts_paused boolean NOT NULL DEFAULT true,
  ADD COLUMN copy_sports text[],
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

-- Preserve current subscriptions when separating alerts from copy execution.
UPDATE integration.polymarket_favorite SET alerts_paused = tips_paused
WHERE alerts_paused IS DISTINCT FROM tips_paused;
