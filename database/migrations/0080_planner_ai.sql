-- Personal conversations are independent of trip membership, history and billing.
-- One turn is also a durable, user-scoped replay receipt. No provider thread,
-- credential, event context or message from another workspace is stored here.
CREATE TABLE workspace_ai_turns (
  user_id uuid NOT NULL REFERENCES workspace_pilots(user_id),
  request_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  subject text NOT NULL,
  digest text NOT NULL CHECK (length(digest)=64),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  prompt text NOT NULL CHECK (length(prompt) BETWEEN 1 AND 8000),
  model text NOT NULL,
  free_model text,
  effective_model text,
  provider text NOT NULL CHECK (provider IN ('kilo','openai','google','anthropic')),
  credential_source text NOT NULL CHECK (credential_source IN ('free','own')),
  effort text CHECK (effort IN ('low','medium','high')),
  status text NOT NULL CHECK (status IN ('started','succeeded','failed')),
  answer text NOT NULL DEFAULT '',
  drafts jsonb NOT NULL DEFAULT '[]'::jsonb,
  review text CHECK (review IN ('pending','applied','dismissed')),
  reviewed_at timestamptz,
  result_ids uuid[] NOT NULL DEFAULT '{}',
  input_tokens bigint CHECK (input_tokens>=0),
  output_tokens bigint CHECK (output_tokens>=0),
  cached_input_tokens bigint CHECK (cached_input_tokens>=0),
  PRIMARY KEY (user_id,request_id),
  CHECK ((credential_source='free')=(provider='kilo')),
  CHECK ((credential_source='free')=(model='guest-free')),
  CHECK (free_model IS NULL OR credential_source='free'),
  CHECK (jsonb_typeof(drafts)='array' AND jsonb_array_length(drafts)<=12),
  CHECK ((review IS NOT NULL)=(jsonb_array_length(drafts)>0)),
  CHECK (review IS NULL OR status='succeeded'),
  CHECK ((reviewed_at IS NOT NULL)=(coalesce(review,'pending')<>'pending'))
);
CREATE UNIQUE INDEX workspace_ai_running ON workspace_ai_turns(user_id) WHERE status='started';
CREATE INDEX workspace_ai_history ON workspace_ai_turns(user_id,conversation_id,created_at DESC);
CREATE INDEX workspace_ai_usage ON workspace_ai_turns(created_at) WHERE credential_source='free';

CREATE TABLE workspace_ai_attempts (
  user_id uuid NOT NULL,
  request_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (user_id,request_id) REFERENCES workspace_ai_turns(user_id,request_id)
);
CREATE INDEX workspace_ai_attempt_time ON workspace_ai_attempts(created_at);
