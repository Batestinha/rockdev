-- New contracts bind optional place grouping to an immutable field-v3 project.
-- Historical batches and normalized operation/proof ledgers remain unchanged.
ALTER TABLE rockdev.offline_sync_batches
  DROP CONSTRAINT rockdev_offline_sync_schema_version_check,
  DROP CONSTRAINT rockdev_offline_submission_state_complete,
  ADD CONSTRAINT rockdev_offline_sync_schema_version_check CHECK (sync_schema_version IN (1,2,3,4,5)),
  ADD CONSTRAINT rockdev_offline_submission_state_complete CHECK (
    (sync_schema_version=1 AND submission_state='LEGACY' AND submission_attempted_at IS NULL AND cancelled_at IS NULL)
    OR (sync_schema_version IN (2,3,4,5) AND submission_state='NEVER_ATTEMPTED' AND submission_attempted_at IS NULL AND cancelled_at IS NULL)
    OR (sync_schema_version IN (2,3,4,5) AND submission_state='SUBMISSION_ATTEMPTED' AND submission_attempted_at IS NOT NULL AND cancelled_at IS NULL)
    OR (sync_schema_version IN (2,3,4,5) AND submission_state='CANCELLED' AND submission_attempted_at IS NULL AND cancelled_at IS NOT NULL)
  );

CREATE OR REPLACE FUNCTION rockdev.validate_offline_batch_field_version()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE marker text;
BEGIN
  IF NEW.sync_schema_version NOT IN (3,4,5) THEN RETURN NEW; END IF;
  SELECT field_schema_version INTO marker FROM rockdev.mergin_projects WHERE id=NEW.project_id;
  IF NEW.payload->>'schemaVersion' IS DISTINCT FROM NEW.sync_schema_version::text
    OR NEW.payload->>'contract' IS DISTINCT FROM 'topomare.rockdev.offline-sync.v' || NEW.sync_schema_version::text
    OR marker IS DISTINCT FROM (CASE WHEN NEW.sync_schema_version=5 THEN 'rockdev-field-v4' WHEN NEW.sync_schema_version=4 THEN 'rockdev-field-v3' ELSE 'rockdev-field-v2' END)
    OR (NEW.sync_schema_version IN (4,5) AND NEW.payload->>'fieldSchemaVersion' IS DISTINCT FROM marker) THEN
    RAISE EXCEPTION 'offline batch schema is not bound to its immutable field project';
  END IF;
  RETURN NEW;
END;
$$;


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
  IF NEW.sync_schema_version IN (2, 3, 4, 5)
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
  IF batch_version NOT IN (3,4,5) THEN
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

-- Register field-v3 routes with the same immutable target and projection completion gates.
CREATE OR REPLACE FUNCTION rockdev.record_field_project_route(
  p_event_id uuid,
  p_project_id text,
  p_field_schema_version text,
  p_accepts_new_work boolean,
  p_actor_user_id uuid,
  p_reason text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rockdev
AS $$
DECLARE
  registered_schema text;
  registered_path text;
  registered_enabled boolean;
  previous_event uuid;
  event_time timestamptz := clock_timestamp();
  event_payload jsonb;
BEGIN
  IF p_event_id IS NULL OR p_actor_user_id IS NULL
     OR p_field_schema_version NOT IN ('rockdev-field-v1', 'rockdev-field-v2', 'rockdev-field-v3', 'rockdev-field-v4')
     OR p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 1 AND 2000 THEN
    RAISE EXCEPTION 'field project route request is invalid';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:field-project-route', 0));
  SELECT project.field_schema_version, project.project_path, project.enabled
  INTO registered_schema, registered_path, registered_enabled
  FROM rockdev.mergin_projects AS project
  WHERE project.id = p_project_id
  FOR SHARE;
  IF NOT FOUND OR registered_schema <> p_field_schema_version THEN
    RAISE EXCEPTION 'field project registration does not match the requested schema';
  END IF;
  IF p_accepts_new_work AND NOT registered_enabled THEN
    RAISE EXCEPTION 'disabled field projects cannot accept new work';
  END IF;
  IF p_field_schema_version = 'rockdev-field-v1' AND NOT p_accepts_new_work
     AND EXISTS (
       SELECT 1 FROM rockdev.offline_sync_batches AS batch
       WHERE batch.project_id = p_project_id
         AND batch.stage NOT IN ('APPLIED', 'QUARANTINED', 'FAILED')
     ) THEN
    RAISE EXCEPTION 'field-v1 accepted work has not reached a terminal state';
  END IF;
  IF p_field_schema_version IN ('rockdev-field-v2','rockdev-field-v3','rockdev-field-v4') THEN
    IF NOT EXISTS (
      SELECT 1 FROM rockdev.field_projection_targets AS target
      WHERE target.project_id = p_project_id
        AND target.project_path = registered_path
        AND target.field_schema_version = p_field_schema_version
    ) THEN
      RAISE EXCEPTION 'field project does not match its immutable projection target';
    END IF;
    IF p_accepts_new_work AND (
      EXISTS (
        SELECT 1
        FROM rockdev.development_place_containers AS place
        WHERE place.source_kind = 'DIRECT'
          AND place.lifecycle <> 'ARCHIVED'
          AND place.tombstoned_at IS NULL
          AND NOT EXISTS (
            SELECT 1
            FROM rockdev.field_projection_intents AS intent
            JOIN rockdev.field_projection_work AS work ON work.intent_id = intent.id
            WHERE intent.target_project_id = p_project_id
              AND intent.container_place_id = place.id
              AND intent.place_aggregate_revision = place.aggregate_revision
              AND intent.place_geometry_revision = place.geometry_revision
              AND work.status = 'APPLIED'
          )
      ) OR EXISTS (
        SELECT 1
        FROM rockdev.boulders AS boulder
        WHERE boulder.place_epoch = 2 AND boulder.creation_origin = 'DIRECT'
          AND boulder.archived_at IS NULL AND boulder.tombstoned_at IS NULL
          AND NOT EXISTS (
            SELECT 1
            FROM rockdev.field_projection_intents AS intent
            JOIN rockdev.field_projection_work AS work ON work.intent_id = intent.id
            WHERE intent.target_project_id = p_project_id
              AND intent.boulder_id = boulder.id
              AND intent.place_aggregate_revision = boulder.aggregate_revision
              AND intent.place_geometry_revision = boulder.geometry_revision
              AND work.status = 'APPLIED'
          )
      )
    ) THEN
      RAISE EXCEPTION 'field active-place projection backfill is incomplete';
    END IF;
  END IF;

  SELECT route.id INTO previous_event
  FROM rockdev.field_project_route_events AS route
  WHERE route.field_schema_version = p_field_schema_version
  ORDER BY route.occurred_at DESC, route.id DESC
  LIMIT 1;
  event_payload := jsonb_build_object(
    'eventId', p_event_id,
    'projectId', p_project_id,
    'fieldSchemaVersion', p_field_schema_version,
    'acceptsNewWork', p_accepts_new_work,
    'actorUserId', p_actor_user_id,
    'reason', btrim(p_reason),
    'previousEventId', previous_event,
    'occurredAt', event_time
  );
  INSERT INTO rockdev.field_project_route_events (
    id, project_id, field_schema_version, accepts_new_work,
    actor_user_id, reason, previous_event_id, occurred_at, event_sha256
  ) VALUES (
    p_event_id, p_project_id, p_field_schema_version, p_accepts_new_work,
    p_actor_user_id, btrim(p_reason), previous_event, event_time,
    rockdev.canonical_json_sha256(event_payload)
  );
  RETURN p_event_id;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.national_field_template_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_TABLE_NAME='field_template_publication_intents' THEN
    IF NEW.manifest_sha256 !~ '^[a-f0-9]{64}$' OR
      NEW.manifest_sha256<>rockdev.canonical_json_sha256(NEW.manifest) OR
      NOT EXISTS(SELECT 1 FROM rockdev.mergin_projects p WHERE p.id=NEW.project_id
        AND p.id IN ('rockdev-field-v3','rockdev-field-v4') AND p.project_path='topomare/'||p.id
        AND p.upstream_project_id=NEW.upstream_project_id AND p.field_schema_version=NEW.field_schema_version AND p.enabled) THEN
      RAISE EXCEPTION 'field template intent differs from the distinct registered native project';
    END IF;
  ELSE
    IF NEW.native_manifest_sha256 !~ '^[a-f0-9]{64}$' OR NOT EXISTS(
      SELECT 1 FROM rockdev.field_template_publication_intents i
      WHERE i.project_id=NEW.project_id AND i.manifest_sha256=NEW.manifest_sha256) THEN
      RAISE EXCEPTION 'field template publication differs from its immutable intent';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.national_field_template_guard() FROM PUBLIC;
