-- New contracts bind optional place grouping to an immutable field-v3 project.
-- Historical batches and normalized operation/proof ledgers remain unchanged.
ALTER TABLE rockdev.offline_sync_batches
  DROP CONSTRAINT rockdev_offline_sync_schema_version_check,
  DROP CONSTRAINT rockdev_offline_submission_state_complete,
  ADD CONSTRAINT rockdev_offline_sync_schema_version_check CHECK (sync_schema_version IN (1,2,3,4)),
  ADD CONSTRAINT rockdev_offline_submission_state_complete CHECK (
    (sync_schema_version=1 AND submission_state='LEGACY' AND submission_attempted_at IS NULL AND cancelled_at IS NULL)
    OR (sync_schema_version IN (2,3,4) AND submission_state='NEVER_ATTEMPTED' AND submission_attempted_at IS NULL AND cancelled_at IS NULL)
    OR (sync_schema_version IN (2,3,4) AND submission_state='SUBMISSION_ATTEMPTED' AND submission_attempted_at IS NOT NULL AND cancelled_at IS NULL)
    OR (sync_schema_version IN (2,3,4) AND submission_state='CANCELLED' AND submission_attempted_at IS NULL AND cancelled_at IS NOT NULL)
  );

CREATE FUNCTION rockdev.validate_offline_batch_field_version()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE marker text;
BEGIN
  IF NEW.sync_schema_version NOT IN (3,4) THEN RETURN NEW; END IF;
  SELECT field_schema_version INTO marker FROM rockdev.mergin_projects WHERE id=NEW.project_id;
  IF NEW.payload->>'schemaVersion' IS DISTINCT FROM NEW.sync_schema_version::text
    OR NEW.payload->>'contract' IS DISTINCT FROM 'topomare.rockdev.offline-sync.v' || NEW.sync_schema_version::text
    OR marker IS DISTINCT FROM (CASE WHEN NEW.sync_schema_version=4 THEN 'rockdev-field-v3' ELSE 'rockdev-field-v2' END)
    OR (NEW.sync_schema_version=4 AND NEW.payload->>'fieldSchemaVersion' IS DISTINCT FROM marker) THEN
    RAISE EXCEPTION 'offline batch schema is not bound to its immutable field project';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER rockdev_offline_batch_field_version_valid BEFORE INSERT ON rockdev.offline_sync_batches
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_offline_batch_field_version();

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
  IF NEW.sync_schema_version IN (2, 3, 4)
     AND OLD.stage = 'QUEUED' AND NEW.stage = 'PUBLISHING'
     AND NEW.submission_state <> 'SUBMISSION_ATTEMPTED' THEN
    RAISE EXCEPTION 'versioned offline batch must be marked attempted before its first network call';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.validate_offline_v3_operation_order()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  creation_ordinal integer;
  batch_version smallint;
BEGIN
  SELECT sync_schema_version INTO batch_version
  FROM rockdev.offline_sync_batches WHERE id = NEW.batch_id FOR KEY SHARE;
  IF batch_version NOT IN (3,4) THEN
    RAISE EXCEPTION 'normalized ordered operations require an offline sync v3 or v4 batch';
  END IF;
  IF NEW.earlier_creation_operation_id IS NOT NULL
     OR NEW.parent_creation_operation_id IS NOT NULL THEN
    SELECT ordinal INTO creation_ordinal
    FROM rockdev.offline_sync_operations_v3
    WHERE batch_id = NEW.batch_id
      AND operation_id = coalesce(
        NEW.earlier_creation_operation_id,
        NEW.parent_creation_operation_id
      )
      AND operation_kind = 'PLACE_CREATE';
    IF NOT FOUND OR creation_ordinal >= NEW.ordinal THEN
      RAISE EXCEPTION 'offline v3 reference must follow its place creation';
    END IF;
  END IF;
  IF NEW.payload IS DISTINCT FROM (
    SELECT payload->'operations'->NEW.ordinal FROM rockdev.offline_sync_batches WHERE id=NEW.batch_id
  ) OR NEW.operation_sha256 IS DISTINCT FROM rockdev.canonical_json_sha256(NEW.payload) THEN
    RAISE EXCEPTION 'ordered operation differs from its immutable batch payload';
  END IF;
  RETURN NEW;
END;
$$;
