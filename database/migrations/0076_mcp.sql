-- Opaque OAuth credentials are indexed by purpose-bound HMAC only. No provider login.
CREATE TABLE mcp_clients (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  redirects text[] NOT NULL CHECK (cardinality(redirects) BETWEEN 1 AND 10),
  method text NOT NULL CHECK (method IN ('none','client_secret_basic','client_secret_post')),
  secret_hash bytea,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((method='none') = (secret_hash IS NULL))
);
CREATE INDEX mcp_clients_age ON mcp_clients(created_at);

CREATE TABLE mcp_grants (
  id uuid PRIMARY KEY,
  client_id uuid NOT NULL REFERENCES mcp_clients(id),
  user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  trip_id uuid NOT NULL,
  member_id uuid NOT NULL,
  FOREIGN KEY(trip_id,member_id) REFERENCES trip_members(trip_id,id) ON DELETE CASCADE,
  issuer text NOT NULL,
  subject text NOT NULL,
  resource text NOT NULL,
  redirect_uri text NOT NULL,
  scope text NOT NULL,
  consent_hash bytea UNIQUE NOT NULL,
  pkce text NOT NULL,
  code_hash bytea NOT NULL UNIQUE,
  issued_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '30 days',
  revoked_at timestamptz,
  access_hash bytea UNIQUE,
  access_until timestamptz,
  refresh_hash bytea UNIQUE,
  CHECK (issuer <> 'urn:stardust:guest')
);
CREATE INDEX mcp_grants_user ON mcp_grants(user_id);
CREATE INDEX mcp_grants_client ON mcp_grants(client_id);
CREATE INDEX mcp_grants_member ON mcp_grants(trip_id,member_id);
CREATE TABLE mcp_spent_refresh (
  digest bytea PRIMARY KEY,
  grant_id uuid NOT NULL REFERENCES mcp_grants(id) ON DELETE CASCADE
);
CREATE INDEX mcp_spent_grant ON mcp_spent_refresh(grant_id);

-- A receipt contains only proposal IDs/revisions, never a memo, prompt, or bill.
CREATE TABLE mcp_receipts (
  trip_id uuid NOT NULL, member_id uuid NOT NULL, user_id uuid NOT NULL,
  request_id uuid NOT NULL, grant_id uuid NOT NULL,
  digest bytea NOT NULL, result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(trip_id,member_id,user_id,request_id)
);

-- Do not revive a connection on reinstatement or reassignment.
CREATE FUNCTION app_mcp_revoke() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'trip_members' THEN
    UPDATE mcp_grants SET revoked_at=now() WHERE trip_id=OLD.trip_id AND member_id=OLD.id AND revoked_at IS NULL;
  ELSIF TG_TABLE_NAME = 'trip_ai_settings' THEN
    UPDATE mcp_grants SET revoked_at=now() WHERE trip_id=OLD.trip_id AND revoked_at IS NULL;
  ELSIF TG_TABLE_NAME = 'oidc_identities' THEN
    UPDATE mcp_grants SET revoked_at=now() WHERE user_id=OLD.user_id AND revoked_at IS NULL;
  ELSE
    UPDATE mcp_grants SET revoked_at=now() WHERE user_id=OLD.id AND revoked_at IS NULL;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER mcp_member_change AFTER UPDATE ON trip_members
  FOR EACH ROW WHEN (NEW.status IS DISTINCT FROM OLD.status OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.role IS DISTINCT FROM OLD.role)
  EXECUTE FUNCTION app_mcp_revoke();
CREATE TRIGGER mcp_suspend AFTER UPDATE ON app_users
  FOR EACH ROW WHEN (NEW.suspended_at IS DISTINCT FROM OLD.suspended_at) EXECUTE FUNCTION app_mcp_revoke();
CREATE TRIGGER mcp_identity_change AFTER UPDATE OF user_id,issuer,subject OR DELETE ON oidc_identities
  FOR EACH ROW EXECUTE FUNCTION app_mcp_revoke();
CREATE TRIGGER mcp_disabled AFTER UPDATE ON trip_ai_settings
  FOR EACH ROW WHEN (NOT NEW.enabled AND OLD.enabled) EXECUTE FUNCTION app_mcp_revoke();
