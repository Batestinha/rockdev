-- No provider secrets are persisted in RockDev. These records bind admission,
-- idempotency, a bounded fallback pass and browser observations to an actor.
CREATE TABLE rockdev.google_3d_attempts (
  attempt_id uuid PRIMARY KEY,
  actor_id uuid NOT NULL,
  session_id uuid NOT NULL,
  request_fingerprint text NOT NULL CHECK (length(request_fingerprint)=64),
  selection_revision bigint NOT NULL CHECK (selection_revision>0),
  account_id uuid NOT NULL,
  credential_version bigint NOT NULL CHECK (credential_version>0),
  validation_only boolean NOT NULL,
  result text CHECK (result IN ('VALID','INVALID','UNKNOWN_ERROR','BROWSER_UNSUPPORTED','QUOTA_EXCEEDED')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '5 minutes',
  UNIQUE(actor_id,session_id,selection_revision,account_id)
);
CREATE INDEX google_3d_attempts_session ON rockdev.google_3d_attempts(actor_id,session_id,selection_revision);
REVOKE ALL ON rockdev.google_3d_attempts FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT ON rockdev.google_3d_attempts TO rockdev_api;
    GRANT UPDATE(result) ON rockdev.google_3d_attempts TO rockdev_api;
  END IF;
END $$;
