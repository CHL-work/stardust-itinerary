-- Only future onboarding grants receive the new lifetime. Existing cookies,
-- deadlines, consumed grants and every trip/member binding stay unchanged.
ALTER TABLE auth_account_sessions
  DROP CONSTRAINT auth_account_sessions_check,
  ADD CONSTRAINT account_grant_deadline CHECK (
    expires_at > created_at AND expires_at <= created_at + interval '24 hours'
  );
COMMENT ON TABLE auth_account_sessions IS
  'Account access before trip creation. One-time trip creation, never trip access; Google-bound personal access is separately checked.';

-- No automatic enrollment. The operator provisions a verified, immutable
-- Google binding out of band. A trip owner is not a workspace pilot.
CREATE TABLE workspace_pilots (
  user_id uuid PRIMARY KEY REFERENCES app_users(id),
  issuer text NOT NULL CHECK (issuer='https://accounts.google.com'),
  subject text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (issuer,subject) REFERENCES oidc_identities (issuer,subject)
);
