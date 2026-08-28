-- Durable RockDev offline field boundary. Offline clients submit immutable,
-- content-addressed work which is published through Mergin before it can enter
-- the development ledger. Platform subjects and devices remain opaque.

CREATE TYPE rockdev.offline_sync_stage AS ENUM (
  'QUEUED',
  'PUBLISHING',
  'MERGIN_COMMITTED',
  'INTAKING',
  'APPLIED',
  'QUARANTINED',
  'FAILED'
);

CREATE TYPE rockdev.offline_object_kind AS ENUM ('PHOTO', 'DRAWPILE_RECORDING');
CREATE TYPE rockdev.topo_contribution_state AS ENUM (
  'RECEIVED', 'LAYER_PENDING', 'APPLIED', 'REJECTED'
);

CREATE TABLE rockdev.field_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES rockdev.development_sites(id) ON DELETE RESTRICT,
  project_id text NOT NULL REFERENCES rockdev.mergin_projects(id) ON DELETE RESTRICT,
  site_feature_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  assigned_by uuid NOT NULL,
  assigned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid,
  revocation_reason text,
  CHECK (expires_at IS NULL OR expires_at > assigned_at),
  CHECK (
    (revoked_at IS NULL AND revoked_by IS NULL AND revocation_reason IS NULL)
    OR
    (revoked_at IS NOT NULL AND revoked_by IS NOT NULL
      AND length(btrim(revocation_reason)) BETWEEN 1 AND 2000)
  )
);

CREATE UNIQUE INDEX rockdev_field_assignments_active_unique
ON rockdev.field_assignments (site_id, actor_user_id)
WHERE revoked_at IS NULL;

CREATE UNIQUE INDEX rockdev_field_assignments_source_active_unique
ON rockdev.field_assignments (project_id, site_feature_id, actor_user_id)
WHERE revoked_at IS NULL;

CREATE INDEX rockdev_field_assignments_actor_idx
ON rockdev.field_assignments (actor_user_id, assigned_at DESC);

CREATE FUNCTION rockdev.protect_field_assignment()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'field assignments are retained and cannot be deleted';
  END IF;
  IF OLD.id IS DISTINCT FROM NEW.id
     OR OLD.site_id IS DISTINCT FROM NEW.site_id
     OR OLD.project_id IS DISTINCT FROM NEW.project_id
     OR OLD.site_feature_id IS DISTINCT FROM NEW.site_feature_id
     OR OLD.actor_user_id IS DISTINCT FROM NEW.actor_user_id
     OR OLD.assigned_by IS DISTINCT FROM NEW.assigned_by
     OR OLD.assigned_at IS DISTINCT FROM NEW.assigned_at
     OR OLD.expires_at IS DISTINCT FROM NEW.expires_at
     OR OLD.revoked_at IS NOT NULL
     OR NEW.revoked_at IS NULL
     OR NEW.revoked_at < OLD.assigned_at THEN
    RAISE EXCEPTION 'field assignment identity and revocation are immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_field_assignment_protected
BEFORE UPDATE OR DELETE ON rockdev.field_assignments
FOR EACH ROW EXECUTE FUNCTION rockdev.protect_field_assignment();

CREATE TRIGGER rockdev_field_assignment_reject_truncate
BEFORE TRUNCATE ON rockdev.field_assignments
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE TABLE rockdev.offline_sync_batches (
  id uuid PRIMARY KEY,
  actor_user_id uuid NOT NULL,
  device_id uuid NOT NULL,
  sequence bigint NOT NULL CHECK (sequence > 0),
  project_id text NOT NULL REFERENCES rockdev.mergin_projects(id) ON DELETE RESTRICT,
  base_project_version bigint NOT NULL CHECK (base_project_version >= 0),
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  stage rockdev.offline_sync_stage NOT NULL DEFAULT 'QUEUED',
  accepted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  publishing_started_at timestamptz,
  mergin_project_version bigint CHECK (mergin_project_version >= 0),
  mergin_committed_at timestamptz,
  intake_batch_id uuid UNIQUE REFERENCES rockdev.intake_batches(id) ON DELETE RESTRICT,
  finalized_at timestamptz,
  failure_code text CHECK (failure_code ~ '^[a-z0-9][a-z0-9._-]{0,127}$'),
  UNIQUE (actor_user_id, device_id, sequence),
  CHECK ((mergin_project_version IS NULL) = (mergin_committed_at IS NULL)),
  CHECK (stage <> 'PUBLISHING' OR publishing_started_at IS NOT NULL),
  CHECK (stage NOT IN ('MERGIN_COMMITTED', 'INTAKING', 'APPLIED', 'QUARANTINED')
    OR mergin_project_version IS NOT NULL),
  CHECK (stage NOT IN ('APPLIED', 'QUARANTINED', 'FAILED') OR finalized_at IS NOT NULL),
  CHECK ((stage = 'FAILED') = (failure_code IS NOT NULL))
);

CREATE INDEX rockdev_offline_sync_batches_actor_idx
ON rockdev.offline_sync_batches (actor_user_id, accepted_at DESC);

CREATE INDEX rockdev_offline_sync_batches_pending_idx
ON rockdev.offline_sync_batches (accepted_at, id)
WHERE stage IN ('QUEUED', 'PUBLISHING', 'MERGIN_COMMITTED', 'INTAKING');

CREATE FUNCTION rockdev.protect_offline_sync_batch()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  old_rank integer;
  new_rank integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'offline sync batches are retained and cannot be deleted';
  END IF;
  IF OLD.id IS DISTINCT FROM NEW.id
     OR OLD.actor_user_id IS DISTINCT FROM NEW.actor_user_id
     OR OLD.device_id IS DISTINCT FROM NEW.device_id
     OR OLD.sequence IS DISTINCT FROM NEW.sequence
     OR OLD.project_id IS DISTINCT FROM NEW.project_id
     OR OLD.base_project_version IS DISTINCT FROM NEW.base_project_version
     OR OLD.request_sha256 IS DISTINCT FROM NEW.request_sha256
     OR OLD.payload IS DISTINCT FROM NEW.payload
     OR OLD.accepted_at IS DISTINCT FROM NEW.accepted_at THEN
    RAISE EXCEPTION 'offline sync batch identity and payload are immutable';
  END IF;
  old_rank := array_position(
    ARRAY['QUEUED','PUBLISHING','MERGIN_COMMITTED','INTAKING','APPLIED']::text[],
    OLD.stage::text
  );
  new_rank := array_position(
    ARRAY['QUEUED','PUBLISHING','MERGIN_COMMITTED','INTAKING','APPLIED']::text[],
    NEW.stage::text
  );
  IF OLD.stage IN ('APPLIED', 'QUARANTINED', 'FAILED')
     OR (NEW.stage NOT IN ('QUARANTINED', 'FAILED')
       AND (old_rank IS NULL OR new_rank IS NULL OR new_rank < old_rank)) THEN
    RAISE EXCEPTION 'offline sync lifecycle is terminal or regressed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_offline_sync_batch_protected
BEFORE UPDATE OR DELETE ON rockdev.offline_sync_batches
FOR EACH ROW EXECUTE FUNCTION rockdev.protect_offline_sync_batch();

CREATE TRIGGER rockdev_offline_sync_batch_reject_truncate
BEFORE TRUNCATE ON rockdev.offline_sync_batches
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE TABLE rockdev.offline_sync_objects (
  batch_id uuid NOT NULL REFERENCES rockdev.offline_sync_batches(id) ON DELETE RESTRICT,
  object_id uuid NOT NULL,
  kind rockdev.offline_object_kind NOT NULL,
  relative_path text NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  byte_size bigint NOT NULL CHECK (byte_size BETWEEN 1 AND 33554432),
  mime_type text NOT NULL CHECK (length(mime_type) BETWEEN 1 AND 255),
  bytes bytea,
  uploaded_at timestamptz,
  PRIMARY KEY (batch_id, object_id),
  UNIQUE (batch_id, relative_path),
  CHECK ((bytes IS NULL) = (uploaded_at IS NULL)),
  CHECK (bytes IS NULL OR octet_length(bytes) = byte_size)
);

CREATE FUNCTION rockdev.protect_offline_sync_object()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'offline sync objects are retained and cannot be deleted';
  END IF;
  IF OLD.batch_id IS DISTINCT FROM NEW.batch_id
     OR OLD.object_id IS DISTINCT FROM NEW.object_id
     OR OLD.kind IS DISTINCT FROM NEW.kind
     OR OLD.relative_path IS DISTINCT FROM NEW.relative_path
     OR OLD.sha256 IS DISTINCT FROM NEW.sha256
     OR OLD.byte_size IS DISTINCT FROM NEW.byte_size
     OR OLD.mime_type IS DISTINCT FROM NEW.mime_type
     OR OLD.bytes IS NOT NULL
     OR NEW.bytes IS NULL
     OR NEW.uploaded_at IS NULL THEN
    RAISE EXCEPTION 'offline sync object identity is immutable and bytes may be bound once';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_offline_sync_object_immutable
BEFORE UPDATE OR DELETE ON rockdev.offline_sync_objects
FOR EACH ROW EXECUTE FUNCTION rockdev.protect_offline_sync_object();

CREATE TRIGGER rockdev_offline_sync_object_reject_truncate
BEFORE TRUNCATE ON rockdev.offline_sync_objects
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE TABLE rockdev.topo_line_contributions (
  id uuid PRIMARY KEY,
  line_id uuid NOT NULL REFERENCES rockdev.topo_lines(id) ON DELETE RESTRICT,
  offline_batch_id uuid REFERENCES rockdev.offline_sync_batches(id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL,
  device_id uuid NOT NULL,
  recording_object_id uuid,
  base_session_ulid text NOT NULL CHECK (base_session_ulid ~ '^[0-7][0-9a-hjkmnp-tv-z]{25}$'),
  base_reset_start_id rockdev.drawpile_history_counter NOT NULL,
  base_history_position rockdev.drawpile_history_counter NOT NULL,
  background_pixel_sha256 text NOT NULL CHECK (background_pixel_sha256 ~ '^[a-f0-9]{64}$'),
  recording_sha256 text NOT NULL CHECK (recording_sha256 ~ '^[a-f0-9]{64}$'),
  drawpile_layer_id bigint CHECK (drawpile_layer_id BETWEEN 1 AND 8388607),
  state rockdev.topo_contribution_state NOT NULL DEFAULT 'RECEIVED',
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  applied_at timestamptz,
  rejection_code text CHECK (rejection_code ~ '^[a-z0-9][a-z0-9._-]{0,127}$'),
  UNIQUE (line_id, actor_user_id, device_id, recording_sha256),
  FOREIGN KEY (offline_batch_id, recording_object_id)
    REFERENCES rockdev.offline_sync_objects(batch_id, object_id) ON DELETE RESTRICT,
  CHECK ((offline_batch_id IS NULL) = (recording_object_id IS NULL)),
  CHECK ((state = 'APPLIED') = (applied_at IS NOT NULL)),
  CHECK ((state = 'REJECTED') = (rejection_code IS NOT NULL))
);

CREATE FUNCTION rockdev.protect_topo_line_contribution()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'topo contributions are retained and cannot be deleted';
  END IF;
  IF OLD.id IS DISTINCT FROM NEW.id
     OR OLD.line_id IS DISTINCT FROM NEW.line_id
     OR OLD.offline_batch_id IS DISTINCT FROM NEW.offline_batch_id
     OR OLD.actor_user_id IS DISTINCT FROM NEW.actor_user_id
     OR OLD.device_id IS DISTINCT FROM NEW.device_id
     OR OLD.recording_object_id IS DISTINCT FROM NEW.recording_object_id
     OR OLD.base_session_ulid IS DISTINCT FROM NEW.base_session_ulid
     OR OLD.base_reset_start_id IS DISTINCT FROM NEW.base_reset_start_id
     OR OLD.base_history_position IS DISTINCT FROM NEW.base_history_position
     OR OLD.background_pixel_sha256 IS DISTINCT FROM NEW.background_pixel_sha256
     OR OLD.recording_sha256 IS DISTINCT FROM NEW.recording_sha256
     OR OLD.received_at IS DISTINCT FROM NEW.received_at
     OR OLD.state IN ('APPLIED', 'REJECTED')
     OR (NEW.state = 'APPLIED' AND NEW.drawpile_layer_id IS NULL)
     OR (OLD.drawpile_layer_id IS NOT NULL
       AND NEW.drawpile_layer_id IS DISTINCT FROM OLD.drawpile_layer_id) THEN
    RAISE EXCEPTION 'topo contribution identity is immutable or lifecycle is terminal';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_topo_line_contribution_immutable
BEFORE UPDATE OR DELETE ON rockdev.topo_line_contributions
FOR EACH ROW EXECUTE FUNCTION rockdev.protect_topo_line_contribution();

CREATE TRIGGER rockdev_topo_line_contribution_reject_truncate
BEFORE TRUNCATE ON rockdev.topo_line_contributions
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();

DO $grant_rockdev_offline$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_api') THEN
    GRANT SELECT, INSERT ON TABLE
      rockdev.field_assignments,
      rockdev.offline_sync_batches,
      rockdev.offline_sync_objects,
      rockdev.topo_line_contributions
    TO rockdev_api;
    GRANT UPDATE (revoked_at, revoked_by, revocation_reason)
      ON rockdev.field_assignments TO rockdev_api;
    GRANT UPDATE (
      stage, publishing_started_at, mergin_project_version,
      mergin_committed_at, intake_batch_id, finalized_at, failure_code
    ) ON rockdev.offline_sync_batches TO rockdev_api;
    GRANT UPDATE (bytes, uploaded_at)
      ON rockdev.offline_sync_objects TO rockdev_api;
    GRANT UPDATE (drawpile_layer_id, state, applied_at, rejection_code)
      ON rockdev.topo_line_contributions TO rockdev_api;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_mergin_worker') THEN
    GRANT SELECT ON TABLE
      rockdev.mergin_projects,
      rockdev.offline_sync_batches,
      rockdev.offline_sync_objects,
      rockdev.topo_line_contributions
    TO rockdev_mergin_worker;
    GRANT UPDATE (
      stage, publishing_started_at, mergin_project_version,
      mergin_committed_at, intake_batch_id, finalized_at, failure_code
    ) ON rockdev.offline_sync_batches TO rockdev_mergin_worker;
    GRANT INSERT ON TABLE rockdev.topo_line_contributions TO rockdev_mergin_worker;
    GRANT INSERT ON TABLE rockdev.audit_events, rockdev.outbox TO rockdev_mergin_worker;
    GRANT USAGE, SELECT ON SEQUENCE rockdev.audit_events_id_seq,
      rockdev.outbox_id_seq TO rockdev_mergin_worker;
  END IF;
END;
$grant_rockdev_offline$;

REVOKE ALL ON FUNCTION rockdev.protect_field_assignment(),
  rockdev.protect_offline_sync_batch(),
  rockdev.protect_offline_sync_object(),
  rockdev.protect_topo_line_contribution()
FROM PUBLIC;

COMMENT ON TABLE rockdev.offline_sync_batches IS
  'Immutable device-authored batches which must pass through an exact Mergin version before reconciliation; stages are monotonic and terminal evidence is retained.';
COMMENT ON TABLE rockdev.topo_line_contributions IS
  'Immutable per-actor/device Drawpile recording branches; the semantic topo line remains the Catalog-facing identity.';
