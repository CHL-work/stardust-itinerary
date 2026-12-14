-- Calendar consent delegated to a personal account is not a trip permission.
CREATE TABLE workspace_google_connections (
  user_id uuid PRIMARY KEY REFERENCES app_users(id),
  issuer text NOT NULL CHECK (issuer='https://accounts.google.com'),
  subject text NOT NULL,
  account_subject text NOT NULL CHECK (length(account_subject) BETWEEN 1 AND 255),
  generation uuid NOT NULL UNIQUE,
  access_encrypted text NOT NULL,
  refresh_encrypted text NOT NULL,
  expires_at timestamptz NOT NULL,
  connected_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Retain the expanded occurrence identity across reconnects and event removal.
CREATE TABLE workspace_calendar_imports (
  user_id uuid NOT NULL REFERENCES app_users(id),
  account_subject text NOT NULL,
  provider_event_id text NOT NULL CHECK (length(provider_event_id) BETWEEN 5 AND 1024),
  event_id uuid NOT NULL UNIQUE REFERENCES personal_events(id),
  source_digest text NOT NULL CHECK (source_digest ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(user_id, account_subject, provider_event_id)
);

-- No Google titles, raw prompts, identities of comparison candidates, or keys.
CREATE TABLE workspace_calendar_reviews (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES app_users(id),
  model text NOT NULL,
  provider text NOT NULL CHECK (provider IN ('openai','anthropic','google','kilo')),
  credential_source text NOT NULL CHECK (credential_source IN ('own','free')),
  effective_model text,
  status text NOT NULL CHECK (status IN ('started','succeeded','failed')),
  input_tokens integer, output_tokens integer, cached_input_tokens integer,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX workspace_reviews_recent ON workspace_calendar_reviews(created_at);
CREATE TABLE workspace_calendar_attempts (
  review_id uuid NOT NULL REFERENCES workspace_calendar_reviews(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX workspace_attempts_recent ON workspace_calendar_attempts(created_at);
