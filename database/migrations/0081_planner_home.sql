-- Account setting, not an event or a destination. Keep the revision on clear
-- so an old editor cannot silently restore a removed address.
CREATE TABLE workspace_home (
  user_id uuid PRIMARY KEY REFERENCES workspace_pilots(user_id),
  address text CHECK (address IS NULL OR length(btrim(address)) BETWEEN 1 AND 500),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0)
);
