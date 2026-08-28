-- A short-lived, one-use browser handoff joins an already-authorized opaque
-- Platform subject to its existing Rockdev-owned Mergin account projection.
-- The browser never receives a Mergin password or bearer token.

CREATE TABLE rockdev.mergin_browser_session_handoffs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code_sha256 text NOT NULL UNIQUE CHECK (code_sha256 ~ '^[a-f0-9]{64}$'),
  actor_user_id uuid NOT NULL,
  mergin_username text NOT NULL,
  project_id text NOT NULL,
  project_path text NOT NULL CHECK (length(project_path) BETWEEN 3 AND 500),
  provider_decision_id uuid NOT NULL,
  provider_decision_sha256 text NOT NULL
    CHECK (provider_decision_sha256 ~ '^[a-f0-9]{64}$'),
  issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  upstream_session_issued_at timestamptz,
  failure_code text CHECK (failure_code ~ '^[a-z0-9][a-z0-9._-]{0,127}$'),
  FOREIGN KEY (actor_user_id)
    REFERENCES rockdev.mergin_account_projections(user_id) ON DELETE RESTRICT,
  FOREIGN KEY (project_id, actor_user_id)
    REFERENCES rockdev.mergin_project_memberships(project_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (project_id, mergin_username)
    REFERENCES rockdev.mergin_project_memberships(project_id, mergin_username) ON DELETE RESTRICT,
  FOREIGN KEY (project_id)
    REFERENCES rockdev.mergin_projects(id) ON DELETE RESTRICT,
  CHECK (expires_at > issued_at AND expires_at <= issued_at + interval '5 minutes'),
  CHECK (consumed_at IS NULL OR consumed_at >= issued_at),
  CHECK (upstream_session_issued_at IS NULL OR upstream_session_issued_at >= consumed_at),
  CHECK (NOT (upstream_session_issued_at IS NOT NULL AND failure_code IS NOT NULL)),
  CHECK (
    consumed_at IS NOT NULL
    OR (upstream_session_issued_at IS NULL AND failure_code IS NULL)
  )
);

CREATE INDEX rockdev_mergin_browser_session_handoffs_actor_idx
  ON rockdev.mergin_browser_session_handoffs (actor_user_id, issued_at DESC);

CREATE FUNCTION rockdev.protect_mergin_browser_session_handoff()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Mergin browser session handoffs are retained and cannot be deleted';
  END IF;
  IF OLD.id IS DISTINCT FROM NEW.id
     OR OLD.code_sha256 IS DISTINCT FROM NEW.code_sha256
     OR OLD.actor_user_id IS DISTINCT FROM NEW.actor_user_id
     OR OLD.mergin_username IS DISTINCT FROM NEW.mergin_username
     OR OLD.project_id IS DISTINCT FROM NEW.project_id
     OR OLD.project_path IS DISTINCT FROM NEW.project_path
     OR OLD.provider_decision_id IS DISTINCT FROM NEW.provider_decision_id
     OR OLD.provider_decision_sha256 IS DISTINCT FROM NEW.provider_decision_sha256
     OR OLD.issued_at IS DISTINCT FROM NEW.issued_at
     OR OLD.expires_at IS DISTINCT FROM NEW.expires_at THEN
    RAISE EXCEPTION 'Mergin browser session handoff identity is immutable';
  END IF;
  IF OLD.consumed_at IS NULL
     AND NEW.consumed_at IS NOT NULL
     AND NEW.upstream_session_issued_at IS NULL
     AND NEW.failure_code IS NULL THEN
    RETURN NEW;
  END IF;
  IF OLD.consumed_at IS NOT NULL
     AND NEW.consumed_at IS NOT DISTINCT FROM OLD.consumed_at
     AND OLD.upstream_session_issued_at IS NULL
     AND OLD.failure_code IS NULL
     AND ((NEW.upstream_session_issued_at IS NOT NULL) <> (NEW.failure_code IS NOT NULL)) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Mergin browser session handoff lifecycle is immutable and monotonic';
END;
$$;

CREATE TRIGGER rockdev_mergin_browser_session_handoff_immutable
BEFORE UPDATE OR DELETE ON rockdev.mergin_browser_session_handoffs
FOR EACH ROW EXECUTE FUNCTION rockdev.protect_mergin_browser_session_handoff();

CREATE FUNCTION rockdev.reject_mergin_browser_session_handoff_truncate()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Mergin browser session handoffs are retained and cannot be truncated';
END;
$$;

CREATE TRIGGER rockdev_mergin_browser_session_handoff_reject_truncate
BEFORE TRUNCATE ON rockdev.mergin_browser_session_handoffs
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_mergin_browser_session_handoff_truncate();

DO $grant_rockdev_api$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_api') THEN
    GRANT SELECT, INSERT ON TABLE
      rockdev.mergin_browser_session_handoffs
    TO rockdev_api;
    GRANT UPDATE (consumed_at, upstream_session_issued_at, failure_code) ON TABLE
      rockdev.mergin_browser_session_handoffs
    TO rockdev_api;
  END IF;
END;
$grant_rockdev_api$;

COMMENT ON TABLE rockdev.mergin_browser_session_handoffs IS
  'Retained one-use evidence joining a request-bound Platform authorization decision to an existing Mergin projection; raw handoff codes and upstream sessions are never stored.';
