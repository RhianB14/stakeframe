CREATE TABLE integration.dot_bet_access (
  user_id text PRIMARY KEY REFERENCES auth."user"(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES core.organization(id) ON DELETE CASCADE,
  grant_id uuid NOT NULL UNIQUE,
  secret_hash text NOT NULL UNIQUE CHECK (secret_hash ~ '^[0-9a-f]{64}$'),
  activated boolean NOT NULL DEFAULT false,
  expires_at timestamptz,
  CHECK (activated = (expires_at IS NULL))
);
