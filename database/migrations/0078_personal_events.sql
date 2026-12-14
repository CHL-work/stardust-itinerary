-- Personal events grant no trip membership. Existing itinerary and expense FKs
-- remain untouched. Timed events store instants; all-day spans are literal
-- inclusive dates, never an inferred midnight in the viewer's timezone.
CREATE TABLE personal_events (
  id uuid PRIMARY KEY,
  owner_user_id uuid NOT NULL REFERENCES app_users(id),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 240),
  item_type text NOT NULL CHECK (item_type IN ('activity','meal','lodging','transport','note')),
  location_name text NOT NULL DEFAULT '' CHECK (length(location_name) <= 500),
  notes text NOT NULL DEFAULT '' CHECK (length(notes) <= 4000),
  time_zone text NOT NULL CHECK (length(time_zone) BETWEEN 1 AND 80),
  starts_at timestamptz,
  ends_at timestamptz,
  starts_on date,
  ends_on date,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT personal_event_time CHECK (
    (starts_on IS NULL AND ends_on IS NULL AND starts_at IS NOT NULL
      AND (ends_at IS NULL OR (ends_at > starts_at AND ends_at - starts_at <= interval '366 days')))
    OR
    (starts_at IS NULL AND ends_at IS NULL AND starts_on IS NOT NULL AND ends_on IS NOT NULL
      AND ends_on - starts_on BETWEEN 0 AND 365)
  )
);
CREATE INDEX personal_events_timed ON personal_events(owner_user_id,starts_at)
  WHERE deleted_at IS NULL AND starts_at IS NOT NULL;
CREATE INDEX personal_events_dates ON personal_events(owner_user_id,starts_on)
  WHERE deleted_at IS NULL AND starts_on IS NOT NULL;

-- The email identifies the intended Google recipient. No account is created
-- or attached until an explicit response; never resurrect a revoked grant.
CREATE TABLE personal_event_invitations (
  id uuid PRIMARY KEY,
  event_id uuid NOT NULL REFERENCES personal_events(id),
  email text NOT NULL CHECK (email=lower(btrim(email)) AND length(email) BETWEEN 3 AND 254),
  user_id uuid REFERENCES app_users(id),
  role text NOT NULL DEFAULT 'viewer' CHECK (role IN ('viewer','editor')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','declined','revoked')),
  hidden boolean NOT NULL DEFAULT false CHECK (NOT hidden OR status='accepted'),
  token_hash bytea UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days',
  CHECK (expires_at > created_at),
  CHECK (status='revoked' OR (status='pending')=(user_id IS NULL)),
  CHECK ((status='pending')=(token_hash IS NOT NULL))
);
CREATE UNIQUE INDEX personal_event_invite_address ON personal_event_invitations(event_id,email)
  WHERE status<>'revoked';
CREATE UNIQUE INDEX personal_event_attendee ON personal_event_invitations(user_id,event_id)
  WHERE status='accepted';
CREATE INDEX personal_event_inbox ON personal_event_invitations(email,expires_at)
  WHERE status='pending';

-- Store each revision and sharing action without persisting raw invitation tokens.
CREATE TABLE personal_event_history (
  id uuid PRIMARY KEY,
  event_id uuid NOT NULL REFERENCES personal_events(id),
  actor_user_id uuid NOT NULL REFERENCES app_users(id),
  revision integer NOT NULL CHECK (revision >= 1),
  action text NOT NULL CHECK (action IN ('create','update','delete','invite','role','revoke','respond','hide')),
  invitation_id uuid REFERENCES personal_event_invitations(id),
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot)='object'),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX personal_event_history_event ON personal_event_history(event_id,created_at);
CREATE UNIQUE INDEX personal_event_revision ON personal_event_history(event_id,revision)
  WHERE action IN ('create','update','delete');
CREATE TRIGGER personal_event_history_immutable BEFORE UPDATE OR DELETE ON personal_event_history
  FOR EACH ROW EXECUTE FUNCTION app_reject_append_only_mutation();
