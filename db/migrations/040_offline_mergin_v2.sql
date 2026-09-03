-- Ordered offline sync v2. Legacy v1 batches remain readable and retain their
-- original lifecycle. A v2 batch is marked attempted before any network call;
-- only never-attempted local creations and their dependent renames can cancel.

CREATE TYPE rockdev.offline_submission_state AS ENUM (
  'LEGACY', 'NEVER_ATTEMPTED', 'SUBMISSION_ATTEMPTED', 'CANCELLED'
);

ALTER TABLE rockdev.offline_sync_batches
  ADD COLUMN sync_schema_version smallint NOT NULL DEFAULT 1 CHECK (sync_schema_version IN (1, 2)),
  ADD COLUMN submission_state rockdev.offline_submission_state NOT NULL DEFAULT 'LEGACY',
  ADD COLUMN submission_attempted_at timestamptz,
  ADD COLUMN cancelled_at timestamptz,
  ADD CONSTRAINT rockdev_offline_submission_state_complete CHECK (
    (sync_schema_version = 1 AND submission_state = 'LEGACY'
      AND submission_attempted_at IS NULL AND cancelled_at IS NULL)
    OR (sync_schema_version = 2 AND submission_state = 'NEVER_ATTEMPTED'
      AND submission_attempted_at IS NULL AND cancelled_at IS NULL)
    OR (sync_schema_version = 2 AND submission_state = 'SUBMISSION_ATTEMPTED'
      AND submission_attempted_at IS NOT NULL AND cancelled_at IS NULL)
    OR (sync_schema_version = 2 AND submission_state = 'CANCELLED'
      AND submission_attempted_at IS NULL AND cancelled_at IS NOT NULL)
  );
CREATE OR REPLACE FUNCTION rockdev.protect_offline_sync_batch()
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
     OR OLD.accepted_at IS DISTINCT FROM NEW.accepted_at
     OR OLD.sync_schema_version IS DISTINCT FROM NEW.sync_schema_version THEN
    RAISE EXCEPTION 'offline sync batch identity and payload are immutable';
  END IF;
  IF OLD.submission_state IN ('LEGACY', 'SUBMISSION_ATTEMPTED', 'CANCELLED')
     AND NEW.submission_state IS DISTINCT FROM OLD.submission_state THEN
    RAISE EXCEPTION 'attempted, cancelled, and legacy offline batches are immutable';
  END IF;
  IF OLD.submission_state = 'NEVER_ATTEMPTED'
     AND NEW.submission_state NOT IN ('NEVER_ATTEMPTED', 'SUBMISSION_ATTEMPTED', 'CANCELLED') THEN
    RAISE EXCEPTION 'invalid offline submission-state transition';
  END IF;
  IF NEW.submission_state = 'SUBMISSION_ATTEMPTED'
     AND (NEW.submission_attempted_at IS NULL OR NEW.cancelled_at IS NOT NULL) THEN
    RAISE EXCEPTION 'attempted offline batch requires its pre-network timestamp';
  END IF;
  IF NEW.submission_state = 'CANCELLED'
     AND (NEW.cancelled_at IS NULL OR NEW.submission_attempted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'only never-attempted offline work can cancel';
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
  IF NEW.sync_schema_version = 2 AND OLD.stage = 'QUEUED' AND NEW.stage = 'PUBLISHING'
     AND NEW.submission_state <> 'SUBMISSION_ATTEMPTED' THEN
    RAISE EXCEPTION 'v2 offline batch must be marked attempted before its first network call';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TABLE rockdev.place_field_assignments_v2 (
  id uuid PRIMARY KEY,
  container_place_id uuid REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  boulder_id uuid REFERENCES rockdev.boulders(id) ON DELETE RESTRICT,
  project_id text NOT NULL REFERENCES rockdev.mergin_projects(id) ON DELETE RESTRICT,
  source_feature_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  assigned_by uuid NOT NULL,
  assigned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid,
  revocation_reason text,
  CHECK ((container_place_id IS NULL) <> (boulder_id IS NULL)),
  CHECK (expires_at IS NULL OR expires_at > assigned_at),
  CHECK ((revoked_at IS NULL AND revoked_by IS NULL AND revocation_reason IS NULL)
    OR (revoked_at IS NOT NULL AND revoked_by IS NOT NULL
      AND length(btrim(revocation_reason)) BETWEEN 1 AND 2000))
);
CREATE UNIQUE INDEX rockdev_place_assignments_v2_container_active_unique
ON rockdev.place_field_assignments_v2 (container_place_id, actor_user_id)
WHERE revoked_at IS NULL AND container_place_id IS NOT NULL;
CREATE UNIQUE INDEX rockdev_place_assignments_v2_boulder_active_unique
ON rockdev.place_field_assignments_v2 (boulder_id, actor_user_id)
WHERE revoked_at IS NULL AND boulder_id IS NOT NULL;
CREATE UNIQUE INDEX rockdev_place_assignments_v2_source_active_unique
ON rockdev.place_field_assignments_v2 (project_id, source_feature_id, actor_user_id)
WHERE revoked_at IS NULL;
CREATE INDEX rockdev_place_assignments_v2_actor_idx
ON rockdev.place_field_assignments_v2 (actor_user_id, project_id, assigned_at DESC);

CREATE TABLE rockdev.offline_sync_operations_v2 (
  batch_id uuid NOT NULL REFERENCES rockdev.offline_sync_batches(id) ON DELETE RESTRICT,
  ordinal integer NOT NULL CHECK (ordinal BETWEEN 0 AND 999),
  operation_id uuid NOT NULL,
  operation_kind text NOT NULL CHECK (operation_kind IN (
    'SITE_CREATE', 'SITE_TRANSITION', 'BOULDER_CREATE', 'PHOTO_SUBMISSION',
    'TOPO_CONTRIBUTION', 'PLACE_RENAME'
  )),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  target_place_id uuid,
  source_feature_id uuid,
  pending_creation_operation_id uuid,
  expected_name text CHECK (length(btrim(expected_name)) BETWEEN 1 AND 240),
  resulting_name text CHECK (length(btrim(resulting_name)) BETWEEN 1 AND 240),
  operation_sha256 text NOT NULL CHECK (operation_sha256 ~ '^[a-f0-9]{64}$'),
  PRIMARY KEY (batch_id, ordinal),
  UNIQUE (batch_id, operation_id),
  CHECK (
    (operation_kind = 'PLACE_RENAME' AND resulting_name IS NOT NULL AND expected_name IS NOT NULL
      AND expected_name <> resulting_name
      AND ((target_place_id IS NOT NULL AND source_feature_id IS NOT NULL
          AND pending_creation_operation_id IS NULL)
        OR (target_place_id IS NULL AND source_feature_id IS NULL
          AND pending_creation_operation_id IS NOT NULL)))
    OR (operation_kind <> 'PLACE_RENAME' AND expected_name IS NULL
      AND resulting_name IS NULL AND pending_creation_operation_id IS NULL)
  )
);

CREATE FUNCTION rockdev.validate_offline_v2_operation_order()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  creation_ordinal integer;
  batch_version smallint;
BEGIN
  SELECT sync_schema_version INTO batch_version
  FROM rockdev.offline_sync_batches WHERE id = NEW.batch_id FOR KEY SHARE;
  IF batch_version <> 2 THEN
    RAISE EXCEPTION 'normalized v2 operations require an offline sync v2 batch';
  END IF;
  IF NEW.pending_creation_operation_id IS NOT NULL THEN
    SELECT ordinal INTO creation_ordinal
    FROM rockdev.offline_sync_operations_v2
    WHERE batch_id = NEW.batch_id
      AND operation_id = NEW.pending_creation_operation_id
      AND operation_kind IN ('SITE_CREATE', 'BOULDER_CREATE');
    IF NOT FOUND OR creation_ordinal >= NEW.ordinal THEN
      RAISE EXCEPTION 'pending-place rename must follow its creation operation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER rockdev_offline_v2_operation_order_valid
BEFORE INSERT ON rockdev.offline_sync_operations_v2
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_offline_v2_operation_order();

CREATE TABLE rockdev.offline_submission_attempt_evidence (
  id uuid PRIMARY KEY,
  batch_id uuid NOT NULL UNIQUE REFERENCES rockdev.offline_sync_batches(id) ON DELETE RESTRICT,
  project_version_observed bigint NOT NULL CHECK (project_version_observed >= 0),
  attempted_at timestamptz NOT NULL,
  evidence_sha256 text NOT NULL UNIQUE CHECK (evidence_sha256 ~ '^[a-f0-9]{64}$')
);

CREATE TABLE rockdev.offline_operation_cancellation_evidence (
  id uuid PRIMARY KEY,
  mutation_id uuid NOT NULL,
  batch_id uuid NOT NULL REFERENCES rockdev.offline_sync_batches(id) ON DELETE RESTRICT,
  creation_operation_id uuid NOT NULL,
  cancelled_operation_ids uuid[] NOT NULL CHECK (cardinality(cancelled_operation_ids) >= 1),
  actor_user_id uuid NOT NULL,
  dependency_evidence jsonb NOT NULL CHECK (jsonb_typeof(dependency_evidence) = 'object'),
  evidence_sha256 text NOT NULL UNIQUE CHECK (evidence_sha256 ~ '^[a-f0-9]{64}$'),
  cancelled_at timestamptz NOT NULL,
  UNIQUE (actor_user_id, mutation_id),
  UNIQUE (batch_id, creation_operation_id)
);

CREATE TABLE rockdev.offline_sync_receipts_v2 (
  id uuid PRIMARY KEY,
  batch_id uuid NOT NULL UNIQUE REFERENCES rockdev.offline_sync_batches(id) ON DELETE RESTRICT,
  ordered_operations_sha256 text NOT NULL CHECK (ordered_operations_sha256 ~ '^[a-f0-9]{64}$'),
  attempted_evidence_id uuid REFERENCES rockdev.offline_submission_attempt_evidence(id) ON DELETE RESTRICT,
  terminal_stage rockdev.offline_sync_stage,
  mergin_project_version bigint CHECK (mergin_project_version >= 0),
  receipt jsonb NOT NULL CHECK (jsonb_typeof(receipt) = 'object'),
  receipt_sha256 text NOT NULL UNIQUE CHECK (receipt_sha256 ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

DO $immutable_triggers$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'offline_sync_operations_v2', 'offline_submission_attempt_evidence',
    'offline_operation_cancellation_evidence', 'offline_sync_receipts_v2'
  ]
  LOOP
    EXECUTE format(
      'CREATE TRIGGER rockdev_%s_immutable BEFORE UPDATE OR DELETE ON rockdev.%I '
      || 'FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change()',
      table_name, table_name
    );
    EXECUTE format(
      'CREATE TRIGGER rockdev_%s_reject_truncate BEFORE TRUNCATE ON rockdev.%I '
      || 'FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change()',
      table_name, table_name
    );
  END LOOP;
END;
$immutable_triggers$;

CREATE FUNCTION rockdev.protect_place_field_assignment_v2()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'v2 place assignments are retained';
  END IF;
  IF OLD.id IS DISTINCT FROM NEW.id OR OLD.container_place_id IS DISTINCT FROM NEW.container_place_id
     OR OLD.boulder_id IS DISTINCT FROM NEW.boulder_id OR OLD.project_id IS DISTINCT FROM NEW.project_id
     OR OLD.source_feature_id IS DISTINCT FROM NEW.source_feature_id
     OR OLD.actor_user_id IS DISTINCT FROM NEW.actor_user_id OR OLD.assigned_by IS DISTINCT FROM NEW.assigned_by
     OR OLD.assigned_at IS DISTINCT FROM NEW.assigned_at OR OLD.expires_at IS DISTINCT FROM NEW.expires_at
     OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL THEN
    RAISE EXCEPTION 'v2 assignment identity and revocation are immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER rockdev_place_field_assignment_v2_protected
BEFORE UPDATE OR DELETE ON rockdev.place_field_assignments_v2
FOR EACH ROW EXECUTE FUNCTION rockdev.protect_place_field_assignment_v2();
CREATE TRIGGER rockdev_place_field_assignment_v2_reject_truncate
BEFORE TRUNCATE ON rockdev.place_field_assignments_v2
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();

REVOKE ALL ON FUNCTION
  rockdev.validate_offline_v2_operation_order(),
  rockdev.protect_place_field_assignment_v2()
FROM PUBLIC;

DO $conditional_grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_api') THEN
    GRANT SELECT, INSERT, UPDATE ON TABLE
      rockdev.offline_sync_batches,
      rockdev.place_field_assignments_v2
    TO rockdev_api;
    GRANT SELECT, INSERT ON TABLE
      rockdev.offline_sync_operations_v2,
      rockdev.offline_submission_attempt_evidence,
      rockdev.offline_operation_cancellation_evidence,
      rockdev.offline_sync_receipts_v2
    TO rockdev_api;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_mergin_worker') THEN
    GRANT SELECT ON TABLE rockdev.offline_sync_operations_v2 TO rockdev_mergin_worker;
    GRANT SELECT, INSERT ON TABLE rockdev.offline_submission_attempt_evidence TO rockdev_mergin_worker;
    GRANT INSERT ON TABLE rockdev.offline_sync_receipts_v2 TO rockdev_mergin_worker;
    GRANT UPDATE (submission_state, submission_attempted_at)
      ON rockdev.offline_sync_batches TO rockdev_mergin_worker;
  END IF;
END;
$conditional_grants$;
