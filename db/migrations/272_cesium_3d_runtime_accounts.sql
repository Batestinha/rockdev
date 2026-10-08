-- Deliberately share the existing 3D allowance ledger; migration must not reset
-- daily/monthly admission counts. Never persist provider tokens or tile URLs.
CREATE TABLE rockdev.cesium_3d_attempts (
  attempt_id uuid PRIMARY KEY, actor_id uuid NOT NULL, session_id uuid NOT NULL,
  request_fingerprint text NOT NULL CHECK (length(request_fingerprint)=64),
  selection_revision bigint NOT NULL CHECK (selection_revision>0),
  account_id uuid NOT NULL, credential_version bigint NOT NULL CHECK (credential_version>0),
  validation_only boolean NOT NULL DEFAULT false,
  result text CHECK (result IN ('VALID','INVALID','NETWORK_ERROR','QUOTA_EXCEEDED',
    'PROVIDER_DRIFT','BROWSER_UNSUPPORTED','UNKNOWN_ERROR')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '20 minutes',
  UNIQUE(actor_id,session_id,selection_revision,account_id)
);
CREATE INDEX cesium_3d_attempts_session ON rockdev.cesium_3d_attempts(actor_id,session_id,selection_revision,created_at);
REVOKE ALL ON rockdev.cesium_3d_attempts FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT ON rockdev.cesium_3d_attempts TO rockdev_api;
    GRANT UPDATE(result) ON rockdev.cesium_3d_attempts TO rockdev_api;
  END IF;
END $$;
