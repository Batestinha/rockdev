-- Retained field-v2 projection ledger and ordered offline-sync v3.  The
-- desired project identity is local configuration only; Platform remains the
-- authority for accounts, memberships, credentials, and grants.

CREATE TYPE rockdev.field_projection_status AS ENUM (
  'PENDING', 'PUBLISHING', 'MERGIN_COMMITTED', 'APPLIED', 'BLOCKED'
);

CREATE TABLE rockdev.field_projection_targets (
  project_id text PRIMARY KEY CHECK (length(btrim(project_id)) BETWEEN 1 AND 255),
  project_path text NOT NULL UNIQUE CHECK (
    project_path = btrim(project_path)
    AND project_path ~ '^[^/[:cntrl:]\\]+/[^/[:cntrl:]\\]+$'
  ),
  field_schema_version text NOT NULL UNIQUE CHECK (field_schema_version = 'rockdev-field-v2'),
  desired_since timestamptz NOT NULL DEFAULT clock_timestamp()
);

INSERT INTO rockdev.field_projection_targets (
  project_id, project_path, field_schema_version
) VALUES ('rockdev-field-v2', 'topomare/rockdev-field-v2', 'rockdev-field-v2');

CREATE TABLE rockdev.field_project_route_events (
  id uuid PRIMARY KEY,
  project_id text NOT NULL REFERENCES rockdev.mergin_projects(id) ON DELETE RESTRICT,
  field_schema_version text NOT NULL CHECK (
    field_schema_version IN ('rockdev-field-v1', 'rockdev-field-v2')
  ),
  accepts_new_work boolean NOT NULL,
  actor_user_id uuid NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 2000),
  previous_event_id uuid REFERENCES rockdev.field_project_route_events(id) ON DELETE RESTRICT,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  event_sha256 text NOT NULL UNIQUE CHECK (event_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE INDEX rockdev_field_project_route_current_idx
ON rockdev.field_project_route_events (occurred_at DESC, id DESC);

CREATE VIEW rockdev.current_field_project_route AS
SELECT DISTINCT ON (route.field_schema_version)
  route.id, route.project_id, route.field_schema_version,
  route.accepts_new_work, route.occurred_at
FROM rockdev.field_project_route_events AS route
ORDER BY route.field_schema_version, route.occurred_at DESC, route.id DESC;

CREATE TABLE rockdev.field_projection_intents (
  id uuid PRIMARY KEY,
  enqueue_order bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  target_project_id text NOT NULL REFERENCES rockdev.field_projection_targets(project_id)
    ON DELETE RESTRICT,
  field_schema_version text NOT NULL CHECK (field_schema_version = 'rockdev-field-v2'),
  container_place_id uuid REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  boulder_id uuid REFERENCES rockdev.boulders(id) ON DELETE RESTRICT,
  place_kind text NOT NULL CHECK (place_kind IN ('REGION', 'AREA', 'SECTOR', 'BOULDER')),
  place_aggregate_revision bigint NOT NULL CHECK (place_aggregate_revision > 0),
  place_geometry_revision bigint NOT NULL CHECK (place_geometry_revision > 0),
  source_feature_id uuid NOT NULL,
  assigned_actor_user_id uuid NOT NULL,
  place_snapshot jsonb NOT NULL CHECK (jsonb_typeof(place_snapshot) = 'object'),
  intent_sha256 text NOT NULL UNIQUE CHECK (
    intent_sha256 ~ '^[a-f0-9]{64}$'
    AND intent_sha256 = rockdev.canonical_json_sha256(place_snapshot)
  ),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((container_place_id IS NULL) <> (boulder_id IS NULL)),
  CHECK ((place_kind = 'BOULDER') = (boulder_id IS NOT NULL)),
  UNIQUE (target_project_id, source_feature_id, place_aggregate_revision)
);
CREATE INDEX rockdev_field_projection_intents_place_idx
ON rockdev.field_projection_intents (
  coalesce(container_place_id, boulder_id), place_aggregate_revision DESC
);

CREATE TABLE rockdev.field_projection_work (
  intent_id uuid PRIMARY KEY REFERENCES rockdev.field_projection_intents(id) ON DELETE RESTRICT,
  status rockdev.field_projection_status NOT NULL DEFAULT 'PENDING',
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 1000),
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_owner text,
  lease_expires_at timestamptz,
  mergin_project_version bigint CHECK (mergin_project_version >= 0),
  committed_at timestamptz,
  applied_at timestamptz,
  blocked_reason text CHECK (blocked_reason ~ '^[a-z0-9][a-z0-9._-]{0,127}$'),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((lease_owner IS NULL) = (lease_expires_at IS NULL)),
  CHECK ((status = 'PUBLISHING') = (lease_owner IS NOT NULL)),
  CHECK (status NOT IN ('MERGIN_COMMITTED', 'APPLIED') OR mergin_project_version IS NOT NULL),
  CHECK ((status = 'APPLIED') = (applied_at IS NOT NULL)),
  CHECK ((status = 'BLOCKED') = (blocked_reason IS NOT NULL))
);
CREATE INDEX rockdev_field_projection_work_pending_idx
ON rockdev.field_projection_work (next_attempt_at, intent_id)
WHERE status IN ('PENDING', 'PUBLISHING');

CREATE TABLE rockdev.field_projection_attempts (
  id uuid PRIMARY KEY,
  intent_id uuid NOT NULL REFERENCES rockdev.field_projection_intents(id) ON DELETE RESTRICT,
  attempt_number integer NOT NULL CHECK (attempt_number BETWEEN 1 AND 1000),
  worker_instance_id text NOT NULL CHECK (length(btrim(worker_instance_id)) BETWEEN 1 AND 255),
  project_version_observed bigint NOT NULL CHECK (project_version_observed >= 0),
  input_sha256 text NOT NULL CHECK (input_sha256 ~ '^[a-f0-9]{64}$'),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (intent_id, attempt_number)
);

CREATE TABLE rockdev.field_projection_receipts (
  id uuid PRIMARY KEY,
  attempt_id uuid NOT NULL REFERENCES rockdev.field_projection_attempts(id) ON DELETE RESTRICT,
  intent_id uuid NOT NULL REFERENCES rockdev.field_projection_intents(id) ON DELETE RESTRICT,
  outcome text NOT NULL CHECK (outcome IN ('RETRY', 'MERGIN_COMMITTED', 'APPLIED', 'BLOCKED')),
  mergin_project_version bigint CHECK (mergin_project_version >= 0),
  sanitized_reason text CHECK (sanitized_reason ~ '^[a-z0-9][a-z0-9._-]{0,127}$'),
  receipt jsonb NOT NULL CHECK (jsonb_typeof(receipt) = 'object'),
  receipt_sha256 text NOT NULL UNIQUE CHECK (
    receipt_sha256 ~ '^[a-f0-9]{64}$'
    AND receipt_sha256 = rockdev.canonical_json_sha256(receipt)
  ),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((outcome IN ('MERGIN_COMMITTED', 'APPLIED')) = (mergin_project_version IS NOT NULL)),
  CHECK ((outcome IN ('RETRY', 'BLOCKED')) = (sanitized_reason IS NOT NULL)),
  UNIQUE (attempt_id, outcome)
);

CREATE TABLE rockdev.field_projection_echoes (
  id uuid PRIMARY KEY,
  intent_id uuid NOT NULL REFERENCES rockdev.field_projection_intents(id) ON DELETE RESTRICT,
  intake_batch_id uuid NOT NULL REFERENCES rockdev.intake_batches(id) ON DELETE RESTRICT,
  project_version bigint NOT NULL CHECK (project_version > 0),
  source_feature_id uuid NOT NULL,
  observed_snapshot_sha256 text NOT NULL CHECK (observed_snapshot_sha256 ~ '^[a-f0-9]{64}$'),
  matched boolean NOT NULL,
  mismatch_reason text CHECK (mismatch_reason ~ '^[a-z0-9][a-z0-9._-]{0,127}$'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (matched = (mismatch_reason IS NULL)),
  UNIQUE (intake_batch_id, source_feature_id)
);

CREATE TABLE rockdev.field_projection_retry_actions (
  id uuid PRIMARY KEY,
  mutation_id uuid NOT NULL,
  intent_id uuid NOT NULL REFERENCES rockdev.field_projection_intents(id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  response_snapshot jsonb NOT NULL CHECK (jsonb_typeof(response_snapshot) = 'object'),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (actor_user_id, mutation_id)
);

ALTER TABLE rockdev.place_field_assignments_v2
  ADD COLUMN projection_intent_id uuid
    REFERENCES rockdev.field_projection_intents(id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX rockdev_place_assignment_projection_actor_unique
ON rockdev.place_field_assignments_v2 (projection_intent_id, actor_user_id)
WHERE revoked_at IS NULL AND projection_intent_id IS NOT NULL;

-- The v2 assignment trigger previously allowed only its terminal revocation.
-- Permit exactly one additional immutable transition: binding an existing
-- active creator assignment to the retained projection intent that made the
-- direct place available in field-v2.
CREATE OR REPLACE FUNCTION rockdev.protect_place_field_assignment_v2()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'v2 place assignments are retained';
  END IF;
  IF OLD.id IS DISTINCT FROM NEW.id
     OR OLD.container_place_id IS DISTINCT FROM NEW.container_place_id
     OR OLD.boulder_id IS DISTINCT FROM NEW.boulder_id
     OR OLD.project_id IS DISTINCT FROM NEW.project_id
     OR OLD.source_feature_id IS DISTINCT FROM NEW.source_feature_id
     OR OLD.actor_user_id IS DISTINCT FROM NEW.actor_user_id
     OR OLD.assigned_by IS DISTINCT FROM NEW.assigned_by
     OR OLD.assigned_at IS DISTINCT FROM NEW.assigned_at
     OR OLD.expires_at IS DISTINCT FROM NEW.expires_at
     OR OLD.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'v2 assignment identity and revocation are immutable';
  END IF;
  IF OLD.projection_intent_id IS DISTINCT FROM NEW.projection_intent_id THEN
    IF OLD.projection_intent_id IS NOT NULL OR NEW.projection_intent_id IS NULL
       OR OLD.revoked_at IS DISTINCT FROM NEW.revoked_at
       OR OLD.revoked_by IS DISTINCT FROM NEW.revoked_by
       OR OLD.revocation_reason IS DISTINCT FROM NEW.revocation_reason THEN
      RAISE EXCEPTION 'v2 assignment projection binding is immutable';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.revoked_at IS NULL THEN
    RAISE EXCEPTION 'v2 active assignments may change only by projection binding or revocation';
  END IF;
  RETURN NEW;
END;
$$;

ALTER TABLE rockdev.offline_sync_batches
  DROP CONSTRAINT offline_sync_batches_sync_schema_version_check,
  DROP CONSTRAINT rockdev_offline_submission_state_complete,
  ADD CONSTRAINT rockdev_offline_sync_schema_version_check
    CHECK (sync_schema_version IN (1, 2, 3)),
  ADD CONSTRAINT rockdev_offline_submission_state_complete CHECK (
    (sync_schema_version = 1 AND submission_state = 'LEGACY'
      AND submission_attempted_at IS NULL AND cancelled_at IS NULL)
    OR (sync_schema_version IN (2, 3) AND submission_state = 'NEVER_ATTEMPTED'
      AND submission_attempted_at IS NULL AND cancelled_at IS NULL)
    OR (sync_schema_version IN (2, 3) AND submission_state = 'SUBMISSION_ATTEMPTED'
      AND submission_attempted_at IS NOT NULL AND cancelled_at IS NULL)
    OR (sync_schema_version IN (2, 3) AND submission_state = 'CANCELLED'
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
  IF NEW.sync_schema_version IN (2, 3)
     AND OLD.stage = 'QUEUED' AND NEW.stage = 'PUBLISHING'
     AND NEW.submission_state <> 'SUBMISSION_ATTEMPTED' THEN
    RAISE EXCEPTION 'v2/v3 offline batch must be marked attempted before its first network call';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TABLE rockdev.offline_sync_operations_v3 (
  batch_id uuid NOT NULL REFERENCES rockdev.offline_sync_batches(id) ON DELETE RESTRICT,
  ordinal integer NOT NULL CHECK (ordinal BETWEEN 0 AND 999),
  operation_id uuid NOT NULL,
  operation_kind text NOT NULL CHECK (operation_kind IN (
    'PLACE_CREATE', 'PLACE_RENAME', 'PLACE_TRANSITION', 'BOULDER_POSITION',
    'BOULDER_PHOTO_SUBMISSION', 'TOPO_CONTRIBUTION'
  )),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  place_kind text CHECK (place_kind IN ('REGION', 'AREA', 'SECTOR', 'BOULDER')),
  source_feature_id uuid,
  target_place_id uuid,
  target_source_feature_id uuid,
  earlier_creation_operation_id uuid,
  parent_place_id uuid,
  parent_source_feature_id uuid,
  parent_creation_operation_id uuid,
  object_id uuid,
  operation_sha256 text NOT NULL CHECK (operation_sha256 ~ '^[a-f0-9]{64}$'),
  PRIMARY KEY (batch_id, ordinal),
  UNIQUE (batch_id, operation_id),
  CHECK ((operation_kind = 'PLACE_CREATE') = (source_feature_id IS NOT NULL)),
  CHECK (operation_kind <> 'PLACE_CREATE' OR place_kind IS NOT NULL),
  CHECK (num_nonnulls(target_place_id, earlier_creation_operation_id) <= 1),
  CHECK (num_nonnulls(parent_place_id, parent_creation_operation_id) <= 1),
  CHECK (target_place_id IS NULL OR target_source_feature_id IS NOT NULL),
  CHECK (parent_place_id IS NULL OR parent_source_feature_id IS NOT NULL),
  CHECK ((operation_kind = 'BOULDER_PHOTO_SUBMISSION') = (object_id IS NOT NULL))
);

CREATE FUNCTION rockdev.validate_offline_v3_operation_order()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  creation_ordinal integer;
  batch_version smallint;
BEGIN
  SELECT sync_schema_version INTO batch_version
  FROM rockdev.offline_sync_batches WHERE id = NEW.batch_id FOR KEY SHARE;
  IF batch_version <> 3 THEN
    RAISE EXCEPTION 'normalized v3 operations require an offline sync v3 batch';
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
  RETURN NEW;
END;
$$;
CREATE TRIGGER rockdev_offline_v3_operation_order_valid
BEFORE INSERT ON rockdev.offline_sync_operations_v3
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_offline_v3_operation_order();

CREATE TABLE rockdev.offline_sync_receipts_v3 (
  id uuid PRIMARY KEY,
  batch_id uuid NOT NULL UNIQUE REFERENCES rockdev.offline_sync_batches(id) ON DELETE RESTRICT,
  ordered_operations_sha256 text NOT NULL CHECK (ordered_operations_sha256 ~ '^[a-f0-9]{64}$'),
  terminal_stage rockdev.offline_sync_stage,
  mergin_project_version bigint CHECK (mergin_project_version >= 0),
  receipt jsonb NOT NULL CHECK (jsonb_typeof(receipt) = 'object'),
  receipt_sha256 text NOT NULL UNIQUE CHECK (
    receipt_sha256 ~ '^[a-f0-9]{64}$'
    AND receipt_sha256 = rockdev.canonical_json_sha256(receipt)
  ),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE FUNCTION rockdev.enqueue_container_field_projection()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  intent_id uuid := gen_random_uuid();
  snapshot jsonb;
  parent_feature_id uuid;
BEGIN
  IF current_user = 'rockdev_mergin_worker'
     AND current_setting('rockdev.suppress_field_projection', true) = 'on' THEN
    RETURN NEW;
  END IF;
  IF NEW.source_kind <> 'DIRECT' OR NEW.tombstoned_at IS NOT NULL THEN RETURN NEW; END IF;
  SELECT CASE
    WHEN parent.source_kind = 'MERGIN'
      AND parent.source_project_id = 'rockdev-field-v2'
      THEN parent.source_feature_id
    ELSE parent.id
  END INTO parent_feature_id
  FROM rockdev.development_place_containers AS parent
  WHERE parent.id = NEW.parent_id;
  snapshot := jsonb_build_object(
    'schemaVersion', 2,
    'fieldSchemaVersion', 'rockdev-field-v2',
    'projectionIntentId', intent_id,
    'sourceFeatureId', NEW.id,
    'kind', NEW.kind,
    'parentFeatureId', parent_feature_id,
    'name', NEW.name,
    'lifecycle', NEW.lifecycle,
    'aggregateRevision', NEW.aggregate_revision,
    'geometryRevision', NEW.geometry_revision,
    'notes', NULL,
    'location', ST_AsGeoJSON(NEW.label_point, 9, 0)::jsonb,
    'observedAt', NEW.updated_at
  );
  INSERT INTO rockdev.field_projection_intents (
    id, target_project_id, field_schema_version, container_place_id,
    place_kind, place_aggregate_revision, place_geometry_revision,
    source_feature_id, assigned_actor_user_id, place_snapshot, intent_sha256
  ) VALUES (
    intent_id, 'rockdev-field-v2', 'rockdev-field-v2', NEW.id,
    NEW.kind::text, NEW.aggregate_revision, NEW.geometry_revision,
    NEW.id, NEW.created_by, snapshot, rockdev.canonical_json_sha256(snapshot)
  ) ON CONFLICT (target_project_id, source_feature_id, place_aggregate_revision) DO NOTHING;
  INSERT INTO rockdev.field_projection_work (intent_id)
  SELECT id FROM rockdev.field_projection_intents
  WHERE target_project_id = 'rockdev-field-v2'
    AND source_feature_id = NEW.id
    AND place_aggregate_revision = NEW.aggregate_revision
  ON CONFLICT ON CONSTRAINT field_projection_work_pkey DO NOTHING;
  RETURN NEW;
END;
$$;

CREATE FUNCTION rockdev.enqueue_boulder_field_projection()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  intent_id uuid := gen_random_uuid();
  snapshot jsonb;
  parent_feature_id uuid;
BEGIN
  IF current_user = 'rockdev_mergin_worker'
     AND current_setting('rockdev.suppress_field_projection', true) = 'on' THEN
    RETURN NEW;
  END IF;
  IF NEW.place_epoch <> 2 OR NEW.creation_origin <> 'DIRECT'
     OR NEW.tombstoned_at IS NOT NULL THEN RETURN NEW; END IF;
  SELECT CASE
    WHEN parent.source_kind = 'MERGIN'
      AND parent.source_project_id = 'rockdev-field-v2'
      THEN parent.source_feature_id
    ELSE parent.id
  END INTO parent_feature_id
  FROM rockdev.development_place_containers AS parent
  WHERE parent.id = NEW.parent_place_id;
  snapshot := jsonb_build_object(
    'schemaVersion', 2,
    'fieldSchemaVersion', 'rockdev-field-v2',
    'projectionIntentId', intent_id,
    'sourceFeatureId', NEW.id,
    'kind', 'BOULDER',
    'parentFeatureId', parent_feature_id,
    'name', NEW.name,
    'lifecycle', 'POTENTIAL_UNVISITED',
    'aggregateRevision', NEW.aggregate_revision,
    'geometryRevision', NEW.geometry_revision,
    'notes', NEW.notes,
    'location', CASE WHEN NEW.location IS NULL THEN NULL
      ELSE ST_AsGeoJSON(NEW.location, 9, 0)::jsonb END,
    'observedAt', NEW.updated_at
  );
  INSERT INTO rockdev.field_projection_intents (
    id, target_project_id, field_schema_version, boulder_id,
    place_kind, place_aggregate_revision, place_geometry_revision,
    source_feature_id, assigned_actor_user_id, place_snapshot, intent_sha256
  ) VALUES (
    intent_id, 'rockdev-field-v2', 'rockdev-field-v2', NEW.id,
    'BOULDER', NEW.aggregate_revision, NEW.geometry_revision,
    NEW.id, NEW.created_by, snapshot, rockdev.canonical_json_sha256(snapshot)
  ) ON CONFLICT (target_project_id, source_feature_id, place_aggregate_revision) DO NOTHING;
  INSERT INTO rockdev.field_projection_work (intent_id)
  SELECT id FROM rockdev.field_projection_intents
  WHERE target_project_id = 'rockdev-field-v2'
    AND source_feature_id = NEW.id
    AND place_aggregate_revision = NEW.aggregate_revision
  ON CONFLICT ON CONSTRAINT field_projection_work_pkey DO NOTHING;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_container_field_projection_enqueue
AFTER INSERT OR UPDATE ON rockdev.development_place_containers
FOR EACH ROW EXECUTE FUNCTION rockdev.enqueue_container_field_projection();
CREATE TRIGGER rockdev_boulder_field_projection_enqueue
AFTER INSERT OR UPDATE ON rockdev.boulders
FOR EACH ROW EXECUTE FUNCTION rockdev.enqueue_boulder_field_projection();

-- Retain an intent for every active direct place that predates this migration.
-- Ordering is parent-first and becomes durable through enqueue_order.
WITH ordered AS MATERIALIZED (
  SELECT place.*, gen_random_uuid() AS intent_id
  FROM rockdev.development_place_containers AS place
  WHERE place.source_kind = 'DIRECT' AND place.tombstoned_at IS NULL
  ORDER BY place.depth, place.id
), snapshots AS MATERIALIZED (
  SELECT ordered.*, jsonb_build_object(
    'schemaVersion', 2,
    'fieldSchemaVersion', 'rockdev-field-v2',
    'projectionIntentId', ordered.intent_id,
    'sourceFeatureId', ordered.id,
    'kind', ordered.kind,
    'parentFeatureId', CASE WHEN ordered.parent_id IS NULL THEN NULL ELSE coalesce((
      SELECT parent.source_feature_id
      FROM rockdev.development_place_containers AS parent
      WHERE parent.id = ordered.parent_id
        AND parent.source_kind = 'MERGIN'
        AND parent.source_project_id = 'rockdev-field-v2'
    ), ordered.parent_id) END,
    'name', ordered.name,
    'lifecycle', ordered.lifecycle,
    'aggregateRevision', ordered.aggregate_revision,
    'geometryRevision', ordered.geometry_revision,
    'notes', NULL,
    'location', ST_AsGeoJSON(ordered.label_point, 9, 0)::jsonb,
    'observedAt', ordered.updated_at
  ) AS snapshot
  FROM ordered
)
INSERT INTO rockdev.field_projection_intents (
  id, target_project_id, field_schema_version, container_place_id,
  place_kind, place_aggregate_revision, place_geometry_revision,
  source_feature_id, assigned_actor_user_id, place_snapshot, intent_sha256
)
SELECT intent_id, 'rockdev-field-v2', 'rockdev-field-v2', id,
       kind::text, aggregate_revision, geometry_revision,
       id, created_by, snapshot, rockdev.canonical_json_sha256(snapshot)
FROM snapshots
ORDER BY depth, id
ON CONFLICT (target_project_id, source_feature_id, place_aggregate_revision) DO NOTHING;

WITH ordered AS MATERIALIZED (
  SELECT boulder.*, parent.depth AS parent_depth, gen_random_uuid() AS intent_id
  FROM rockdev.boulders AS boulder
  JOIN rockdev.development_place_containers AS parent
    ON parent.id = boulder.parent_place_id
  WHERE boulder.place_epoch = 2
    AND boulder.creation_origin = 'DIRECT'
    AND boulder.tombstoned_at IS NULL
  ORDER BY parent.depth + 1, boulder.id
), snapshots AS MATERIALIZED (
  SELECT ordered.*, jsonb_build_object(
    'schemaVersion', 2,
    'fieldSchemaVersion', 'rockdev-field-v2',
    'projectionIntentId', ordered.intent_id,
    'sourceFeatureId', ordered.id,
    'kind', 'BOULDER',
    'parentFeatureId', coalesce((
      SELECT field_parent.source_feature_id
      FROM rockdev.development_place_containers AS field_parent
      WHERE field_parent.id = ordered.parent_place_id
        AND field_parent.source_kind = 'MERGIN'
        AND field_parent.source_project_id = 'rockdev-field-v2'
    ), ordered.parent_place_id),
    'name', ordered.name,
    'lifecycle', 'POTENTIAL_UNVISITED',
    'aggregateRevision', ordered.aggregate_revision,
    'geometryRevision', ordered.geometry_revision,
    'notes', ordered.notes,
    'location', CASE WHEN ordered.location IS NULL THEN NULL
      ELSE ST_AsGeoJSON(ordered.location, 9, 0)::jsonb END,
    'observedAt', ordered.updated_at
  ) AS snapshot
  FROM ordered
)
INSERT INTO rockdev.field_projection_intents (
  id, target_project_id, field_schema_version, boulder_id,
  place_kind, place_aggregate_revision, place_geometry_revision,
  source_feature_id, assigned_actor_user_id, place_snapshot, intent_sha256
)
SELECT intent_id, 'rockdev-field-v2', 'rockdev-field-v2', id,
       'BOULDER', aggregate_revision, geometry_revision,
       id, created_by, snapshot, rockdev.canonical_json_sha256(snapshot)
FROM snapshots
ORDER BY parent_depth + 1, id
ON CONFLICT (target_project_id, source_feature_id, place_aggregate_revision) DO NOTHING;

INSERT INTO rockdev.field_projection_work (intent_id)
SELECT intent.id
FROM rockdev.field_projection_intents AS intent
LEFT JOIN rockdev.field_projection_work AS work ON work.intent_id = intent.id
WHERE work.intent_id IS NULL
ORDER BY intent.enqueue_order;

CREATE FUNCTION rockdev.record_field_project_route(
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
     OR p_field_schema_version NOT IN ('rockdev-field-v1', 'rockdev-field-v2')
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
  IF p_field_schema_version = 'rockdev-field-v2' THEN
    IF NOT EXISTS (
      SELECT 1 FROM rockdev.field_projection_targets AS target
      WHERE target.project_id = p_project_id
        AND target.project_path = registered_path
        AND target.field_schema_version = p_field_schema_version
    ) THEN
      RAISE EXCEPTION 'field-v2 project does not match its immutable projection target';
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
      RAISE EXCEPTION 'field-v2 active-place projection backfill is incomplete';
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

DO $immutable_triggers$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'field_projection_targets', 'field_project_route_events',
    'field_projection_intents', 'field_projection_attempts',
    'field_projection_receipts', 'field_projection_echoes',
    'field_projection_retry_actions', 'offline_sync_operations_v3',
    'offline_sync_receipts_v3'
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

REVOKE ALL ON FUNCTION
  rockdev.validate_offline_v3_operation_order(),
  rockdev.enqueue_container_field_projection(),
  rockdev.enqueue_boulder_field_projection(),
  rockdev.record_field_project_route(uuid,text,text,boolean,uuid,text)
FROM PUBLIC;

DO $conditional_grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_api') THEN
    GRANT SELECT ON TABLE
      rockdev.field_projection_targets,
      rockdev.field_project_route_events,
      rockdev.current_field_project_route,
      rockdev.field_projection_attempts,
      rockdev.field_projection_receipts,
      rockdev.field_projection_echoes
    TO rockdev_api;
    GRANT SELECT, INSERT ON TABLE
      rockdev.field_projection_intents,
      rockdev.field_projection_retry_actions,
      rockdev.offline_sync_operations_v3,
      rockdev.offline_sync_receipts_v3
    TO rockdev_api;
    GRANT SELECT, INSERT, UPDATE ON TABLE rockdev.field_projection_work TO rockdev_api;
    GRANT USAGE, SELECT ON SEQUENCE rockdev.field_projection_intents_enqueue_order_seq
    TO rockdev_api;
    -- The projection triggers and v3 receipt checks execute in the caller's
    -- security context. Migration 021 revoked PUBLIC function execution, so
    -- grant only the deterministic digest helpers needed by those writes.
    GRANT EXECUTE ON FUNCTION
      rockdev.canonical_json(jsonb),
      rockdev.canonical_json_sha256(jsonb),
      rockdev.canonical_upload_gateway_rejection_receipt(jsonb),
      rockdev.upload_gateway_rejection_receipt_sha256(jsonb),
      rockdev.jsonb_object_key_count(jsonb),
      rockdev.bump_site_aggregate_revision(uuid)
    TO rockdev_api;
    GRANT UPDATE (projection_intent_id) ON TABLE rockdev.place_field_assignments_v2
    TO rockdev_api;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_mergin_worker') THEN
    GRANT SELECT ON TABLE
      rockdev.field_projection_targets,
      rockdev.field_project_route_events,
      rockdev.current_field_project_route,
      rockdev.offline_sync_operations_v3
    TO rockdev_mergin_worker;
    GRANT SELECT, INSERT ON TABLE rockdev.field_projection_intents TO rockdev_mergin_worker;
    GRANT SELECT, INSERT, UPDATE ON TABLE rockdev.field_projection_work TO rockdev_mergin_worker;
    GRANT SELECT, INSERT ON TABLE
      rockdev.field_projection_attempts,
      rockdev.field_projection_receipts,
      rockdev.field_projection_echoes,
      rockdev.offline_sync_receipts_v3,
      rockdev.place_geometry_revisions,
      rockdev.place_actions,
      rockdev.boulder_place_actions,
      rockdev.detector_training_staleness_events_v2
    TO rockdev_mergin_worker;
    GRANT SELECT ON TABLE
      rockdev.detector_area_bindings,
      rockdev.detector_training_snapshots_v2
    TO rockdev_mergin_worker;
    GRANT SELECT, INSERT, UPDATE ON TABLE
      rockdev.development_place_containers,
      rockdev.boulders
    TO rockdev_mergin_worker;
    GRANT SELECT, INSERT ON TABLE rockdev.place_field_assignments_v2
    TO rockdev_mergin_worker;
    GRANT UPDATE (projection_intent_id)
      ON rockdev.place_field_assignments_v2 TO rockdev_mergin_worker;
    GRANT USAGE, SELECT ON SEQUENCE rockdev.field_projection_intents_enqueue_order_seq
    TO rockdev_mergin_worker;
    GRANT EXECUTE ON FUNCTION
      rockdev.canonical_json(jsonb),
      rockdev.canonical_json_sha256(jsonb),
      rockdev.bump_site_aggregate_revision(uuid)
    TO rockdev_mergin_worker;
    GRANT UPDATE (submission_state, submission_attempted_at)
      ON rockdev.offline_sync_batches TO rockdev_mergin_worker;
    GRANT EXECUTE ON FUNCTION
      rockdev.v2_place_has_blocked_ancestor(uuid),
      rockdev.derive_place_automatic_footprint(uuid)
    TO rockdev_mergin_worker;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_operator') THEN
    GRANT SELECT ON TABLE rockdev.field_project_route_events TO rockdev_operator;
    GRANT EXECUTE ON FUNCTION
      rockdev.record_field_project_route(uuid,text,text,boolean,uuid,text)
    TO rockdev_operator;
    GRANT SELECT ON TABLE
      rockdev.field_projection_intents,
      rockdev.field_projection_work,
      rockdev.field_projection_receipts,
      rockdev.field_projection_echoes
    TO rockdev_operator;
  END IF;
END;
$conditional_grants$;
