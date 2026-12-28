CREATE TABLE IF NOT EXISTS accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  digest bytea PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts ON DELETE CASCADE,
  expires_at timestamptz NOT NULL DEFAULT now() + interval '12 hours'
);
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions (expires_at);

CREATE TABLE IF NOT EXISTS projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES accounts ON DELETE CASCADE,
  name text NOT NULL,
  domain text NOT NULL,
  environment text NOT NULL,
  key_digest bytea UNIQUE,
  UNIQUE (owner_id, domain, environment)
);

CREATE TABLE IF NOT EXISTS events (
  project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
  id uuid NOT NULL,
  observed_at timestamptz NOT NULL,
  type text NOT NULL,
  visitor text NOT NULL,
  signal text NOT NULL,
  agent text,
  source text,
  result text,
  PRIMARY KEY (project_id, id)
);
CREATE INDEX IF NOT EXISTS events_recent ON events (project_id, observed_at DESC);
