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

-- Additive upgrade for existing installations. Only validated security fields
-- are stored in data, separately from the traffic and authentication stream.
CREATE TABLE IF NOT EXISTS security_events (
  project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
  id uuid NOT NULL,
  observed_at timestamptz NOT NULL,
  ordinal bigint GENERATED ALWAYS AS IDENTITY,
  type text NOT NULL CHECK (type IN ('decision','alert','delivery','audit','header')),
  data jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object'),
  PRIMARY KEY (project_id, id)
);
CREATE INDEX IF NOT EXISTS security_recent ON security_events (project_id, observed_at DESC, ordinal DESC);
CREATE INDEX IF NOT EXISTS security_by_type ON security_events (project_id, type, observed_at DESC, ordinal DESC);
CREATE UNIQUE INDEX IF NOT EXISTS security_transitions
  ON security_events (project_id, (data->>'incidentId'), (data->>'rule'), (data->>'state'))
  WHERE type='alert';
