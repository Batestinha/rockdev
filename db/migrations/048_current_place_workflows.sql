-- Additive current-place command/evidence and detector review-policy foundations.
-- This migration does not activate the irreversible client cutoff or enable a worker.

CREATE TABLE rockdev.detector_review_policy_versions (
  version smallint PRIMARY KEY CHECK (version IN (1, 2)),
  policy jsonb NOT NULL CHECK (jsonb_typeof(policy) = 'object'),
  policy_sha256 text NOT NULL UNIQUE CHECK (
    policy_sha256 ~ '^[a-f0-9]{64}$' AND policy_sha256 = rockdev.canonical_json_sha256(policy)
  ),
  introduced_by_service text NOT NULL CHECK (introduced_by_service = 'schema-migration-048'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (policy = jsonb_build_object(
    'schemaVersion', 1, 'contract', 'topomare.rockdev.detector-review-policy.v1',
    'version', version, 'candidateEpoch', 4,
    'positivePotential', CASE version WHEN 1 THEN 'REQUIRED' ELSE 'FORBIDDEN' END,
    'browserReviewSchemaVersion', CASE version WHEN 1 THEN 2 ELSE 3 END
  ))
);
INSERT INTO rockdev.detector_review_policy_versions (version, policy, policy_sha256, introduced_by_service)
SELECT version, policy, rockdev.canonical_json_sha256(policy), 'schema-migration-048'
FROM (SELECT version, jsonb_build_object(
  'schemaVersion', 1, 'contract', 'topomare.rockdev.detector-review-policy.v1',
  'version', version, 'candidateEpoch', 4,
  'positivePotential', CASE version WHEN 1 THEN 'REQUIRED' ELSE 'FORBIDDEN' END,
  'browserReviewSchemaVersion', CASE version WHEN 1 THEN 2 ELSE 3 END
) AS policy FROM generate_series(1, 2) AS version) AS policies;

ALTER TABLE rockdev.detector_candidate_reviews_v4
  ADD COLUMN review_policy_version smallint NOT NULL DEFAULT 1
    REFERENCES rockdev.detector_review_policy_versions(version) ON DELETE RESTRICT,
  DROP CONSTRAINT detector_candidate_reviews_v4_check,
  ADD CONSTRAINT rockdev_detector_review_v4_policy_evidence CHECK ((
    (label = 'UNSURE' AND evidence_photo_id IS NULL AND observation_location IS NULL
      AND observation_accuracy_metres IS NULL AND observed_at IS NULL AND potential IS NULL)
    OR (label IN ('POSITIVE', 'NEGATIVE') AND evidence_photo_id IS NOT NULL
      AND observation_location IS NOT NULL AND observation_accuracy_metres BETWEEN 0 AND 30
      AND observed_at IS NOT NULL
      AND ((label = 'POSITIVE' AND (
          (review_policy_version = 1 AND potential BETWEEN 1 AND 3)
          OR (review_policy_version = 2 AND potential IS NULL)))
        OR (label = 'NEGATIVE' AND potential IS NULL AND note IS NOT NULL
          AND length(btrim(note)) BETWEEN 1 AND 2000)))
  ) IS TRUE) NOT VALID;

ALTER TABLE rockdev.detector_resolved_labels_v4
  ADD COLUMN review_policy_version smallint NOT NULL DEFAULT 1
    REFERENCES rockdev.detector_review_policy_versions(version) ON DELETE RESTRICT,
  DROP CONSTRAINT detector_resolved_labels_v4_check,
  ADD CONSTRAINT rockdev_detector_resolved_v4_policy_evidence CHECK ((
    (label = 'POSITIVE' AND sector_id IS NOT NULL AND boulder_id IS NOT NULL
      AND ((review_policy_version = 1 AND potential BETWEEN 1 AND 3)
        OR (review_policy_version = 2 AND potential IS NULL)))
    OR (label = 'NEGATIVE' AND potential IS NULL AND sector_id IS NULL AND boulder_id IS NULL
      AND note IS NOT NULL AND length(btrim(note)) BETWEEN 1 AND 2000)
  ) IS TRUE) NOT VALID;

-- NOT VALID deliberately preserves any historic row admitted by SQL's former
-- nullable CHECK expression. New writes are strict; no old potential is repaired,
-- inferred, cleared or retrospectively attributed to the new policy.
CREATE FUNCTION rockdev.validate_detector_resolved_review_policy()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, rockdev, public AS $$
DECLARE source_review rockdev.detector_candidate_reviews_v4%ROWTYPE;
BEGIN
  SELECT * INTO source_review FROM rockdev.detector_candidate_reviews_v4 WHERE id = NEW.review_id;
  IF NOT FOUND OR
    ROW(NEW.candidate_id, NEW.review_policy_version, NEW.label, NEW.evidence_photo_id,
        NEW.potential, NEW.note, NEW.observation_location, NEW.observation_accuracy_metres, NEW.observed_at)
    IS DISTINCT FROM
    ROW(source_review.candidate_id, source_review.review_policy_version, source_review.label, source_review.evidence_photo_id,
        source_review.potential, source_review.note, source_review.observation_location, source_review.observation_accuracy_metres, source_review.observed_at) THEN
    RAISE EXCEPTION 'resolved detector evidence must bind the exact human review and policy';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER rockdev_detector_resolved_review_policy_bound
BEFORE INSERT ON rockdev.detector_resolved_labels_v4
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_detector_resolved_review_policy();
CREATE INDEX rockdev_detector_review_v4_policy_idx
ON rockdev.detector_candidate_reviews_v4 (review_policy_version, reviewed_at, id);
CREATE INDEX rockdev_detector_resolved_v4_policy_idx
ON rockdev.detector_resolved_labels_v4 (review_policy_version, label, resolved_at, id);

CREATE TABLE rockdev.place_mergin_commands (
  id uuid PRIMARY KEY,
  mutation_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  container_place_id uuid REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  boulder_id uuid REFERENCES rockdev.boulders(id) ON DELETE RESTRICT,
  place_kind text NOT NULL CHECK (place_kind IN ('REGION', 'AREA', 'SECTOR', 'BOULDER')),
  source_project_id text NOT NULL REFERENCES rockdev.mergin_projects(id) ON DELETE RESTRICT,
  source_feature_id uuid NOT NULL,
  field_schema_version text NOT NULL CHECK (field_schema_version = 'rockdev-field-v2'),
  expected_aggregate_revision bigint NOT NULL CHECK (expected_aggregate_revision BETWEEN 1 AND 9007199254740991),
  expected_geometry_revision bigint NOT NULL CHECK (expected_geometry_revision BETWEEN 1 AND 9007199254740991),
  expected_source_project_version bigint NOT NULL CHECK (expected_source_project_version BETWEEN 0 AND 9007199254740991),
  operation text NOT NULL CHECK (operation IN ('RENAME', 'LIFECYCLE', 'BOULDER_POSITION', 'CONTAINER_GEOMETRY')),
  request jsonb NOT NULL CHECK (jsonb_typeof(request) = 'object' AND octet_length(request::text) <= 512 * 1024),
  request_sha256 text NOT NULL CHECK (
    request_sha256 ~ '^[a-f0-9]{64}$' AND request_sha256 = rockdev.canonical_json_sha256(request)
  ),
  basis jsonb NOT NULL CHECK (jsonb_typeof(basis) = 'object' AND octet_length(basis::text) <= 512 * 1024),
  basis_sha256 text NOT NULL CHECK (basis_sha256 ~ '^[a-f0-9]{64}$' AND basis_sha256 = rockdev.canonical_json_sha256(basis)),
  created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (actor_user_id, mutation_id),
  CHECK ((container_place_id IS NULL) <> (boulder_id IS NULL)),
  CHECK ((place_kind = 'BOULDER') = (boulder_id IS NOT NULL)),
  CHECK ((operation <> 'BOULDER_POSITION' OR boulder_id IS NOT NULL)
    AND (operation NOT IN ('LIFECYCLE', 'CONTAINER_GEOMETRY') OR container_place_id IS NOT NULL))
);
CREATE INDEX rockdev_place_mergin_commands_target_idx
ON rockdev.place_mergin_commands (coalesce(container_place_id, boulder_id), created_at DESC, id);
CREATE INDEX rockdev_place_mergin_commands_project_idx
ON rockdev.place_mergin_commands (source_project_id, source_feature_id, created_at, id);

CREATE TABLE rockdev.place_mergin_command_events (
  id uuid PRIMARY KEY,
  command_id uuid NOT NULL REFERENCES rockdev.place_mergin_commands(id) ON DELETE RESTRICT,
  revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 10000),
  previous_event_id uuid UNIQUE REFERENCES rockdev.place_mergin_command_events(id) ON DELETE RESTRICT,
  status text NOT NULL CHECK (status IN ('queued', 'publishing', 'committed', 'applied', 'quarantined', 'failed')),
  actor_user_id uuid,
  actor_service text CHECK (actor_service IN ('mergin-command-publisher', 'mergin-intake')),
  lease_owner text CHECK (length(btrim(lease_owner)) BETWEEN 1 AND 255),
  lease_expires_at timestamptz,
  source_project_version bigint CHECK (source_project_version BETWEEN 0 AND 9007199254740991),
  failure_code text CHECK (failure_code ~ '^[a-z0-9][a-z0-9._-]{0,127}$'),
  detail jsonb NOT NULL CHECK (jsonb_typeof(detail) = 'object' AND octet_length(detail::text) <= 128 * 1024),
  detail_sha256 text NOT NULL CHECK (detail_sha256 ~ '^[a-f0-9]{64}$' AND detail_sha256 = rockdev.canonical_json_sha256(detail)),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (command_id, revision),
  UNIQUE (command_id, id),
  CHECK ((revision = 1) = (previous_event_id IS NULL)),
  CHECK ((actor_user_id IS NULL) <> (actor_service IS NULL)),
  CHECK ((status = 'queued') = (actor_user_id IS NOT NULL)),
  CHECK ((status = 'publishing') = (lease_owner IS NOT NULL)),
  CHECK ((lease_owner IS NULL) = (lease_expires_at IS NULL)),
  CHECK (lease_expires_at IS NULL OR (lease_expires_at > recorded_at AND lease_expires_at <= recorded_at + interval '5 minutes')),
  CHECK ((status IN ('quarantined', 'failed')) = (failure_code IS NOT NULL)),
  CHECK (status NOT IN ('committed', 'applied') OR source_project_version IS NOT NULL),
  CHECK (source_project_version IS NULL OR status IN ('committed', 'applied', 'quarantined'))
);
CREATE INDEX rockdev_place_mergin_command_events_current_idx
ON rockdev.place_mergin_command_events (command_id, revision DESC);
CREATE VIEW rockdev.current_place_mergin_command_status AS
SELECT DISTINCT ON (command_id) * FROM rockdev.place_mergin_command_events
ORDER BY command_id, revision DESC;

CREATE TABLE rockdev.place_mergin_command_receipts (
  id uuid PRIMARY KEY,
  command_id uuid NOT NULL REFERENCES rockdev.place_mergin_commands(id) ON DELETE RESTRICT,
  event_id uuid NOT NULL UNIQUE,
  stage text NOT NULL CHECK (stage IN ('PUBLICATION', 'RECONCILIATION')),
  source_project_version bigint NOT NULL CHECK (source_project_version BETWEEN 1 AND 9007199254740991),
  intake_batch_id uuid REFERENCES rockdev.intake_batches(id) ON DELETE RESTRICT,
  source_geopackage_sha256 text NOT NULL CHECK (source_geopackage_sha256 ~ '^[a-f0-9]{64}$'),
  marker_sha256 text NOT NULL CHECK (marker_sha256 ~ '^[a-f0-9]{64}$'),
  observed_state jsonb NOT NULL CHECK (jsonb_typeof(observed_state) = 'object' AND octet_length(observed_state::text) <= 512 * 1024),
  observed_state_sha256 text NOT NULL CHECK (observed_state_sha256 ~ '^[a-f0-9]{64}$'
    AND observed_state_sha256 = rockdev.canonical_json_sha256(observed_state)),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (command_id, stage),
  FOREIGN KEY (command_id, event_id) REFERENCES rockdev.place_mergin_command_events(command_id, id) ON DELETE RESTRICT,
  CHECK ((stage = 'RECONCILIATION') = (intake_batch_id IS NOT NULL))
);

-- A conflicting native version is not a publication by the command's actor.
-- Keep the full reader proof private to the worker/operator and the failure detail small.
CREATE TABLE rockdev.place_mergin_command_nonpublication_receipts (
  id uuid PRIMARY KEY,
  command_id uuid NOT NULL UNIQUE REFERENCES rockdev.place_mergin_commands(id) ON DELETE RESTRICT,
  event_id uuid NOT NULL UNIQUE,
  conflicting_project_version bigint NOT NULL CHECK (conflicting_project_version BETWEEN 1 AND 9007199254740991),
  proof jsonb NOT NULL CHECK (jsonb_typeof(proof)='object' AND octet_length(proof::text)<=32*1024*1024),
  proof_sha256 text NOT NULL CHECK (proof_sha256 ~ '^[a-f0-9]{64}$' AND proof_sha256=rockdev.canonical_json_sha256(proof)),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (command_id,event_id) REFERENCES rockdev.place_mergin_command_events(command_id,id) ON DELETE RESTRICT
);

CREATE TABLE rockdev.place_action_details (
  id uuid PRIMARY KEY,
  place_action_id uuid UNIQUE REFERENCES rockdev.place_actions(id) ON DELETE RESTRICT,
  boulder_action_id uuid UNIQUE REFERENCES rockdev.boulder_place_actions(id) ON DELETE RESTRICT,
  correction_action_id uuid UNIQUE REFERENCES rockdev.place_correction_actions(id) ON DELETE RESTRICT,
  mergin_command_id uuid UNIQUE REFERENCES rockdev.place_mergin_commands(id) ON DELETE RESTRICT,
  detail jsonb NOT NULL CHECK (jsonb_typeof(detail) = 'object' AND octet_length(detail::text) <= 512 * 1024),
  detail_sha256 text NOT NULL UNIQUE CHECK (detail_sha256 ~ '^[a-f0-9]{64}$' AND detail_sha256 = rockdev.canonical_json_sha256(detail)),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (num_nonnulls(place_action_id, boulder_action_id, correction_action_id, mergin_command_id) = 1)
);

-- Match the browser's strict two-dimensional WGS84 geometry envelope before
-- PostGIS parsing; nulls, extensions, holes and oversized rings fail closed.
CREATE FUNCTION rockdev.place_command_geometry(value jsonb, expected_type text)
RETURNS public.geometry LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog, rockdev, public AS $$
DECLARE coordinates jsonb; position jsonb; result public.geometry;
BEGIN
  IF (jsonb_typeof(value) = 'object' AND value ?& ARRAY['type','coordinates']
    AND value - ARRAY['type','coordinates'] = '{}'::jsonb
    AND value->>'type' = expected_type AND expected_type IN ('Point','Polygon')
    AND jsonb_typeof(value->'coordinates') = 'array') IS NOT TRUE THEN
    RAISE EXCEPTION 'invalid strict place geometry';
  END IF;
  coordinates := value->'coordinates';
  IF expected_type = 'Point' THEN
    coordinates := jsonb_build_array(coordinates);
  ELSE
    IF jsonb_array_length(coordinates) <> 1 OR jsonb_typeof(coordinates->0) IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'place footprints require one exterior ring';
    END IF;
    coordinates := coordinates->0;
    IF jsonb_array_length(coordinates) NOT BETWEEN 4 AND 20000
      OR coordinates->0 IS DISTINCT FROM coordinates->(jsonb_array_length(coordinates)-1) THEN
      RAISE EXCEPTION 'place footprint ring must be bounded and closed';
    END IF;
  END IF;
  FOR position IN SELECT jsonb_array_elements(coordinates) LOOP
    IF jsonb_typeof(position) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'invalid place coordinate'; END IF;
    IF (jsonb_array_length(position) = 2 AND jsonb_typeof(position->0) = 'number'
      AND jsonb_typeof(position->1) = 'number') IS NOT TRUE THEN RAISE EXCEPTION 'invalid place coordinate'; END IF;
    IF ((position->>0)::numeric BETWEEN -180 AND 180 AND (position->>1)::numeric BETWEEN -90 AND 90) IS NOT TRUE THEN
      RAISE EXCEPTION 'place coordinates must be bounded WGS84';
    END IF;
  END LOOP;
  result := ST_SetSRID(ST_GeomFromGeoJSON(value),4326);
  IF (NOT ST_IsEmpty(result) AND ST_IsValid(result) AND ST_NDims(result) = 2) IS NOT TRUE THEN
    RAISE EXCEPTION 'place geometry must be nonempty and valid';
  END IF;
  RETURN result;
END;
$$;

CREATE FUNCTION rockdev.place_mergin_command_basis(target_container_id uuid, target_boulder_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = pg_catalog, rockdev, public AS $$
DECLARE result jsonb;
BEGIN
  IF (target_container_id IS NULL) = (target_boulder_id IS NULL) THEN
    RAISE EXCEPTION 'one current source-owned place is required';
  END IF;
  IF target_container_id IS NOT NULL THEN
    SELECT jsonb_build_object('placeId', id, 'kind', kind, 'parentId', parent_id, 'name', name,
      'lifecycle', lifecycle, 'labelPoint', ST_AsGeoJSON(label_point,9,0)::jsonb,
      'footprint', ST_AsGeoJSON(footprint,9,0)::jsonb, 'footprintMode', footprint_mode,
      'aggregateRevision', aggregate_revision, 'geometryRevision', geometry_revision,
      'sourceProjectId', source_project_id, 'sourceFeatureId', source_feature_id)
    INTO result FROM rockdev.development_place_containers
    WHERE id = target_container_id AND source_kind = 'MERGIN' AND tombstoned_at IS NULL;
  ELSE
    SELECT jsonb_build_object('placeId', id, 'kind', 'BOULDER', 'parentId', parent_place_id, 'name', name,
      'location', ST_AsGeoJSON(location,9,0)::jsonb, 'positionSource', position_source,
      'aggregateRevision', aggregate_revision, 'geometryRevision', geometry_revision,
      'sourceProjectId', source_project_id, 'sourceFeatureId', source_feature_id)
    INTO result FROM rockdev.boulders
    WHERE id = target_boulder_id AND place_epoch = 2 AND source_kind = 'MERGIN'
      AND tombstoned_at IS NULL AND archived_at IS NULL;
  END IF;
  IF result IS NULL THEN RAISE EXCEPTION 'one active field-v2 source-owned place is required'; END IF;
  RETURN result;
END;
$$;

-- Locking requires UPDATE privileges in PostgreSQL. This narrowly scoped helper
-- locks and reads the existing Mergin projections without granting API callers
-- permission to mutate account or membership projections.
CREATE FUNCTION rockdev.lock_place_command_source(project_id text, actor_id uuid, source_version bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, rockdev AS $$
DECLARE account_username text;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('rockdev:field-project-route',0));
  PERFORM 1 FROM rockdev.mergin_projects AS project
    JOIN rockdev.current_field_project_route AS route ON route.project_id=project.id
      AND route.field_schema_version=project.field_schema_version AND route.accepts_new_work
    WHERE project.id=lock_place_command_source.project_id AND project.enabled
      AND project.field_schema_version='rockdev-field-v2' AND project.last_reconciled_version=source_version
    FOR SHARE OF project;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT mergin_username INTO account_username FROM rockdev.mergin_account_projections
    WHERE user_id=actor_id AND active FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM rockdev.mergin_project_memberships AS membership
    WHERE membership.project_id=lock_place_command_source.project_id AND membership.user_id=actor_id
      AND membership.mergin_username=account_username AND membership.active AND membership.role IN ('writer','editor') FOR SHARE;
  RETURN FOUND;
END;
$$;

CREATE FUNCTION rockdev.validate_place_mergin_command()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, rockdev, public AS $$
DECLARE
  expected_basis jsonb;
  request_keys text[];
  target_point geometry;
  target_footprint geometry;
BEGIN
  IF NOT rockdev.lock_place_command_source(NEW.source_project_id,NEW.actor_user_id,NEW.expected_source_project_version) THEN
    RAISE EXCEPTION 'place command needs a current accepted field-v2 membership and source version';
  END IF;
  -- Serialize enqueue and terminal decisions by target. Canonical row locks also
  -- prevent a direct/intake edit from changing the captured basis mid-enqueue.
  PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:place-mergin-command:' || coalesce(NEW.container_place_id, NEW.boulder_id)::text, 0));
  IF NEW.container_place_id IS NOT NULL THEN
    PERFORM 1 FROM rockdev.development_place_containers WHERE id = NEW.container_place_id FOR UPDATE;
  ELSE
    PERFORM 1 FROM rockdev.boulders WHERE id = NEW.boulder_id FOR UPDATE;
  END IF;
  expected_basis := rockdev.place_mergin_command_basis(NEW.container_place_id, NEW.boulder_id);
  IF expected_basis IS DISTINCT FROM NEW.basis
    OR (expected_basis->>'kind') IS DISTINCT FROM NEW.place_kind
    OR (expected_basis->>'sourceProjectId') IS DISTINCT FROM NEW.source_project_id
    OR (expected_basis->>'sourceFeatureId') IS DISTINCT FROM NEW.source_feature_id::text
    OR (expected_basis->>'aggregateRevision')::bigint IS DISTINCT FROM NEW.expected_aggregate_revision
    OR (expected_basis->>'geometryRevision')::bigint IS DISTINCT FROM NEW.expected_geometry_revision THEN
    RAISE EXCEPTION 'place command source binding or expected revisions are stale';
  END IF;
  IF EXISTS (SELECT 1 FROM rockdev.place_mergin_commands AS command
    JOIN rockdev.current_place_mergin_command_status AS state ON state.command_id = command.id
    WHERE coalesce(command.container_place_id, command.boulder_id) = coalesce(NEW.container_place_id, NEW.boulder_id)
      AND state.status NOT IN ('applied', 'quarantined', 'failed')) THEN
    RAISE EXCEPTION 'a non-terminal command already owns this place';
  END IF;
  request_keys := ARRAY['mutationId','expectedAggregateRevision','expectedGeometryRevision','expectedSourceProjectVersion','reason','operation'];
  request_keys := request_keys || CASE NEW.operation
    WHEN 'RENAME' THEN ARRAY['name'] WHEN 'LIFECYCLE' THEN ARRAY['lifecycle']
    WHEN 'BOULDER_POSITION' THEN ARRAY['location','positionSource'] ELSE ARRAY['labelPoint','footprint'] END;
  IF NEW.operation = 'BOULDER_POSITION' THEN
    IF NEW.request ? 'accuracyMetres' THEN request_keys := request_keys || ARRAY['accuracyMetres']; END IF;
    IF NEW.request ? 'observedAt' THEN request_keys := request_keys || ARRAY['observedAt']; END IF;
  END IF;
  IF NOT (NEW.request ?& request_keys) OR NEW.request - request_keys <> '{}'::jsonb
    OR NEW.request->>'mutationId' IS DISTINCT FROM NEW.mutation_id::text
    OR NEW.request->'expectedAggregateRevision' IS DISTINCT FROM to_jsonb(NEW.expected_aggregate_revision)
    OR NEW.request->'expectedGeometryRevision' IS DISTINCT FROM to_jsonb(NEW.expected_geometry_revision)
    OR NEW.request->'expectedSourceProjectVersion' IS DISTINCT FROM to_jsonb(NEW.expected_source_project_version)
    OR NEW.request->>'operation' IS DISTINCT FROM NEW.operation
    OR jsonb_typeof(NEW.request->'reason') IS DISTINCT FROM 'string'
    OR NEW.request->>'reason' IS DISTINCT FROM btrim(NEW.request->>'reason')
    OR length(btrim(NEW.request->>'reason')) NOT BETWEEN 1 AND 2000 THEN
    RAISE EXCEPTION 'place command requires its strict canonical request';
  END IF;
  IF NEW.operation = 'RENAME' THEN
    IF jsonb_typeof(NEW.request->'name') IS DISTINCT FROM 'string'
      OR length(btrim(NEW.request->>'name')) NOT BETWEEN 1 AND 240
      OR NEW.request->>'name' <> btrim(NEW.request->>'name')
      OR NEW.request->>'name' = expected_basis->>'name' THEN
      RAISE EXCEPTION 'rename requires a different nonempty name';
    END IF;
  ELSIF NEW.operation = 'LIFECYCLE' THEN
    IF jsonb_typeof(NEW.request->'lifecycle') IS DISTINCT FROM 'string'
      OR NEW.request->>'lifecycle' NOT IN ('POTENTIAL_UNVISITED','SCOUTED','BUSTED','DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED','ARCHIVED')
      OR NEW.request->>'lifecycle' = expected_basis->>'lifecycle' THEN
      RAISE EXCEPTION 'lifecycle requires a different supported state';
    END IF;
  ELSIF NEW.operation = 'BOULDER_POSITION' THEN
    IF (NEW.request->>'positionSource' IN ('MANUAL','GPS')) IS NOT TRUE THEN RAISE EXCEPTION 'invalid position source'; END IF;
    IF NEW.request ? 'accuracyMetres' AND (jsonb_typeof(NEW.request->'accuracyMetres') = 'number'
      AND (NEW.request->>'accuracyMetres')::numeric BETWEEN 0 AND 100) IS NOT TRUE THEN
      RAISE EXCEPTION 'invalid position accuracy';
    END IF;
    IF NEW.request ? 'observedAt' THEN
      IF jsonb_typeof(NEW.request->'observedAt') IS DISTINCT FROM 'string'
        OR (NEW.request->>'observedAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9]([.][0-9]+)?)?(Z|[+-][0-9]{2}:?[0-9]{2})$') IS NOT TRUE
        THEN RAISE EXCEPTION 'invalid position observation timestamp'; END IF;
      IF NOT isfinite((NEW.request->>'observedAt')::timestamptz) THEN RAISE EXCEPTION 'invalid position observation timestamp'; END IF;
    END IF;
    target_point := rockdev.place_command_geometry(NEW.request->'location','Point');
    IF ST_AsGeoJSON(target_point,9,0)::jsonb = expected_basis->'location' THEN
      RAISE EXCEPTION 'position requires a different bounded point';
    END IF;
  ELSE
    target_point := rockdev.place_command_geometry(NEW.request->'labelPoint','Point');
    target_footprint := rockdev.place_command_geometry(NEW.request->'footprint','Polygon');
    IF NOT ST_Covers(target_footprint, target_point)
      OR (ST_AsGeoJSON(target_point,9,0)::jsonb = expected_basis->'labelPoint'
        AND ST_Equals(target_footprint, ST_GeomFromGeoJSON(expected_basis->'footprint'))) THEN
      RAISE EXCEPTION 'geometry requires a different bounded exterior polygon and covered label point';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER rockdev_place_mergin_command_valid BEFORE INSERT ON rockdev.place_mergin_commands
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_place_mergin_command();

CREATE FUNCTION rockdev.place_mergin_command_expected_result(command rockdev.place_mergin_commands)
RETURNS jsonb LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, rockdev, public AS $$
  SELECT command.basis || jsonb_build_object('aggregateRevision',command.expected_aggregate_revision+1,
    'geometryRevision',command.expected_geometry_revision + CASE WHEN command.operation IN ('BOULDER_POSITION','CONTAINER_GEOMETRY') THEN 1 ELSE 0 END)
    || CASE command.operation
      WHEN 'RENAME' THEN jsonb_build_object('name',command.request->'name')
      WHEN 'LIFECYCLE' THEN jsonb_build_object('lifecycle',command.request->'lifecycle')
      WHEN 'BOULDER_POSITION' THEN jsonb_build_object('location',ST_AsGeoJSON(rockdev.place_command_geometry(command.request->'location','Point'),9,0)::jsonb,
        'positionSource',command.request->'positionSource')
      ELSE jsonb_build_object('labelPoint',ST_AsGeoJSON(rockdev.place_command_geometry(command.request->'labelPoint','Point'),9,0)::jsonb,
        'footprint',ST_AsGeoJSON(rockdev.place_command_geometry(command.request->'footprint','Polygon'),9,0)::jsonb,'footprintMode','CURATED') END;
$$;

CREATE FUNCTION rockdev.place_mergin_command_marker(command rockdev.place_mergin_commands)
RETURNS jsonb LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, rockdev, public AS $$
  SELECT jsonb_build_object('schemaVersion',1,'contract','topomare.rockdev.place-mergin-command-marker.v1',
    'commandId',command.id,'sourceProjectId',command.source_project_id,'sourceFeatureId',command.source_feature_id,
    'requestSha256',command.request_sha256,'basisSha256',command.basis_sha256,
    'resultSha256',rockdev.canonical_json_sha256(rockdev.place_mergin_command_expected_result(command)),
    'actor',jsonb_build_object('kind','PLATFORM_USER','subject',command.actor_user_id));
$$;

CREATE FUNCTION rockdev.validate_place_mergin_command_event()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, rockdev, public AS $$
DECLARE command rockdev.place_mergin_commands%ROWTYPE; previous rockdev.place_mergin_command_events%ROWTYPE;
BEGIN
  SELECT * INTO STRICT command FROM rockdev.place_mergin_commands WHERE id = NEW.command_id;
  PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:place-mergin-command:' || coalesce(command.container_place_id, command.boulder_id)::text, 0));
  SELECT * INTO previous FROM rockdev.current_place_mergin_command_status WHERE command_id = NEW.command_id;
  IF NEW.previous_event_id IS DISTINCT FROM previous.id OR NEW.revision <> coalesce(previous.revision, 0) + 1 THEN
    RAISE EXCEPTION 'place command event has a stale predecessor';
  END IF;
  IF (previous.id IS NULL AND NEW.status <> 'queued')
    OR (previous.status = 'queued' AND NEW.status NOT IN ('publishing','failed','quarantined'))
    OR (previous.status = 'publishing' AND NEW.status NOT IN ('publishing','committed','failed','quarantined'))
    OR (previous.status = 'committed' AND NEW.status NOT IN ('applied','quarantined'))
    OR previous.status IN ('applied','quarantined','failed') THEN
    RAISE EXCEPTION 'invalid place command status transition';
  END IF;
  IF NEW.status = 'queued' THEN
    IF NEW.actor_user_id IS DISTINCT FROM command.actor_user_id THEN RAISE EXCEPTION 'queued command actor changed'; END IF;
  ELSE
    IF current_user NOT IN ('rockdev_mergin_worker', 'rockdev_owner') THEN
      RAISE EXCEPTION 'only the Mergin worker may advance command execution';
    END IF;
    IF (NEW.status = 'publishing' AND NEW.actor_service IS DISTINCT FROM 'mergin-command-publisher')
      OR (NEW.status = 'failed' AND NEW.actor_service NOT IN ('mergin-command-publisher','mergin-intake'))
      OR (NEW.status = 'committed' AND NEW.actor_service NOT IN ('mergin-command-publisher','mergin-intake'))
      OR (NEW.status = 'applied' AND NEW.actor_service IS DISTINCT FROM 'mergin-intake') THEN
      RAISE EXCEPTION 'command execution has the wrong authenticated service actor';
    END IF;
  END IF;
  IF NEW.status='failed' AND ((NEW.actor_service='mergin-intake' AND
      (previous.status IS DISTINCT FROM 'publishing' OR NEW.failure_code IS DISTINCT FROM 'native_version_consumed'))
    OR (NEW.failure_code='native_version_consumed' AND NEW.actor_service IS DISTINCT FROM 'mergin-intake')) THEN
    RAISE EXCEPTION 'native nonpublication failure requires the intake service and a publishing predecessor';
  END IF;
  IF previous.status = 'publishing' AND NEW.status = 'publishing' AND previous.lease_expires_at > clock_timestamp() THEN
    RAISE EXCEPTION 'place command publisher still owns an unexpired lease';
  END IF;
  IF NEW.source_project_version IS NOT NULL AND NEW.source_project_version <= command.expected_source_project_version THEN
    RAISE EXCEPTION 'place command publication must advance its frozen source version';
  END IF;
  IF previous.status = 'committed' AND NEW.source_project_version IS DISTINCT FROM previous.source_project_version THEN
    RAISE EXCEPTION 'reconciliation changed the committed source version';
  END IF;
  IF NEW.status = 'quarantined' AND NEW.actor_service IS DISTINCT FROM
    (CASE WHEN previous.status = 'committed' THEN 'mergin-intake' ELSE 'mergin-command-publisher' END) THEN
    RAISE EXCEPTION 'command quarantine has the wrong execution owner';
  END IF;
  IF previous.status IS DISTINCT FROM 'committed' AND NEW.status = 'quarantined' AND NEW.source_project_version IS NOT NULL THEN
    RAISE EXCEPTION 'a publication must be retained before reconciliation quarantine';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER rockdev_place_mergin_command_event_valid BEFORE INSERT ON rockdev.place_mergin_command_events
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_place_mergin_command_event();

CREATE FUNCTION rockdev.initialize_place_mergin_command()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, rockdev, public AS $$
DECLARE queued_detail jsonb;
BEGIN
  queued_detail := jsonb_build_object('commandId', NEW.id, 'requestSha256', NEW.request_sha256, 'basisSha256', NEW.basis_sha256);
  INSERT INTO rockdev.place_mergin_command_events (id,command_id,revision,status,actor_user_id,detail,detail_sha256)
  VALUES (public.gen_random_uuid(), NEW.id, 1, 'queued', NEW.actor_user_id, queued_detail, rockdev.canonical_json_sha256(queued_detail));
  RETURN NEW;
END;
$$;
CREATE TRIGGER rockdev_place_mergin_command_initialize AFTER INSERT ON rockdev.place_mergin_commands
FOR EACH ROW EXECUTE FUNCTION rockdev.initialize_place_mergin_command();

CREATE FUNCTION rockdev.audit_place_mergin_command_event()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, rockdev, public AS $$
DECLARE event_detail jsonb;
BEGIN
  event_detail := jsonb_build_object('commandId',NEW.command_id,'eventId',NEW.id,'revision',NEW.revision,'status',NEW.status,
    'previousEventId',NEW.previous_event_id,'detailSha256',NEW.detail_sha256,
    'actor',CASE WHEN NEW.actor_user_id IS NOT NULL THEN jsonb_build_object('kind','PLATFORM_USER','subject',NEW.actor_user_id)
      ELSE jsonb_build_object('kind','SERVICE','name',NEW.actor_service) END);
  INSERT INTO rockdev.audit_events (actor_user_id,actor_service,action,target_type,target_id,detail)
  VALUES (NEW.actor_user_id,NEW.actor_service,'rockdev.place.mergin_command.'||NEW.status,'rockdev.place_mergin_command',NEW.command_id::text,event_detail);
  INSERT INTO rockdev.outbox (topic,aggregate_id,payload)
  VALUES ('rockdev.place.mergin_command.'||NEW.status,NEW.command_id,event_detail);
  RETURN NEW;
END;
$$;
CREATE TRIGGER rockdev_place_mergin_command_event_audit AFTER INSERT ON rockdev.place_mergin_command_events
FOR EACH ROW EXECUTE FUNCTION rockdev.audit_place_mergin_command_event();

CREATE FUNCTION rockdev.validate_place_mergin_command_receipt()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, rockdev, public AS $$
DECLARE command rockdev.place_mergin_commands%ROWTYPE; event rockdev.place_mergin_command_events%ROWTYPE;
  intake rockdev.intake_batches%ROWTYPE; publication rockdev.place_mergin_command_receipts%ROWTYPE;
  expected_result jsonb; marker_bytes bytea; accepted_payload jsonb;
BEGIN
  SELECT * INTO STRICT command FROM rockdev.place_mergin_commands WHERE id = NEW.command_id;
  SELECT * INTO STRICT event FROM rockdev.place_mergin_command_events WHERE id = NEW.event_id AND command_id = NEW.command_id;
  IF NEW.source_project_version IS DISTINCT FROM event.source_project_version
    OR (NEW.stage = 'PUBLICATION' AND event.status <> 'committed')
    OR (NEW.stage = 'RECONCILIATION' AND event.status NOT IN ('applied','quarantined')) THEN
    RAISE EXCEPTION 'command receipt does not bind its exact status event and source version';
  END IF;
  expected_result := rockdev.place_mergin_command_expected_result(command);
  marker_bytes := convert_to(rockdev.canonical_json(rockdev.place_mergin_command_marker(command)),'UTF8');
  IF NEW.source_project_version IS DISTINCT FROM command.expected_source_project_version+1
    OR NEW.marker_sha256 IS DISTINCT FROM encode(digest(marker_bytes,'sha256'),'hex')
    OR (event.status IN ('committed','applied') AND NEW.observed_state IS DISTINCT FROM expected_result) THEN
    RAISE EXCEPTION 'command receipt must retain the exact requested result and immutable marker';
  END IF;
  IF NEW.stage = 'RECONCILIATION' THEN
    SELECT * INTO STRICT publication FROM rockdev.place_mergin_command_receipts WHERE command_id = NEW.command_id AND stage = 'PUBLICATION';
    SELECT * INTO STRICT intake FROM rockdev.intake_batches WHERE id = NEW.intake_batch_id;
    IF intake.project_id IS DISTINCT FROM command.source_project_id OR intake.actor_user_id IS DISTINCT FROM command.actor_user_id
      OR intake.project_version IS DISTINCT FROM publication.source_project_version
      OR intake.source_geopackage_sha256 IS DISTINCT FROM publication.source_geopackage_sha256
      OR NEW.source_geopackage_sha256 IS DISTINCT FROM publication.source_geopackage_sha256
      OR NEW.marker_sha256 IS DISTINCT FROM publication.marker_sha256 THEN
      RAISE EXCEPTION 'command reconciliation does not bind its actual retained native intake';
    END IF;
    IF (jsonb_typeof(intake.payload->'publicationMarkers') = 'array'
      AND intake.payload->'publicationMarkers' = jsonb_build_array(jsonb_build_object(
        'kind','PLACE_COMMAND','ledgerId',command.id,'path','place-commands/'||command.id::text||'.json',
        'size',octet_length(marker_bytes),'sha1',encode(digest(marker_bytes,'sha1'),'hex'),
        'sha256',encode(digest(marker_bytes,'sha256'),'hex')))) IS NOT TRUE THEN
      RAISE EXCEPTION 'command marker is absent from the retained native version';
    END IF;
    IF (intake.provenance_kind='MERGIN_NATIVE_GPKG_V1' AND intake.field_schema_version='rockdev-field-v2'
      AND intake.source_change_kind='UPDATED' AND intake.change_count=1
      AND jsonb_typeof(intake.payload->'changes')='array' AND jsonb_array_length(intake.payload->'changes')=1
      AND intake.payload->'changes'->0 @> jsonb_build_object('operation','UPSERT','entityKind','DEVELOPMENT_PLACE','featureId',command.source_feature_id)) IS NOT TRUE THEN
      RAISE EXCEPTION 'command reconciliation requires its one actual native place update';
    END IF;
    IF event.status = 'applied' THEN
      accepted_payload := jsonb_build_object('sourceProjectId',command.source_project_id,
        'sourceProjectVersion',NEW.source_project_version,'change',jsonb_build_object(
          'operation','UPSERT','entityKind','DEVELOPMENT_PLACE','featureId',command.source_feature_id,
          'payload',jsonb_build_object('kind',command.place_kind,'name',expected_result->'name',
            'aggregateRevision',expected_result->'aggregateRevision','geometryRevision',expected_result->'geometryRevision',
            'location',CASE WHEN command.boulder_id IS NOT NULL THEN expected_result->'location' ELSE expected_result->'labelPoint' END)
            || CASE WHEN command.container_place_id IS NOT NULL THEN jsonb_build_object('lifecycle',expected_result->'lifecycle') ELSE '{}'::jsonb END));
      IF NOT EXISTS (SELECT 1 FROM rockdev.accepted_events
        WHERE intake_batch_id = intake.id AND entity_id = coalesce(command.container_place_id, command.boulder_id)
          AND entity_type = CASE WHEN command.boulder_id IS NULL THEN 'development_place' ELSE 'boulder' END
          AND actor_user_id = command.actor_user_id AND payload->'change'=intake.payload->'changes'->0
          AND jsonb_set(payload,'{change,payload,location}',CASE WHEN payload#>'{change,payload,location}'='null'::jsonb THEN 'null'::jsonb ELSE
            ST_AsGeoJSON(rockdev.place_command_geometry(payload#>'{change,payload,location}','Point'),9,0)::jsonb END) @> accepted_payload
          AND payload_sha256 = rockdev.canonical_json_sha256(payload))
        OR rockdev.place_mergin_command_basis(command.container_place_id,command.boulder_id) IS DISTINCT FROM expected_result THEN
        RAISE EXCEPTION 'applied command has no exact accepted and reconciled place change';
      END IF;
    ELSIF NOT EXISTS(SELECT 1 FROM rockdev.quarantined_changes
      WHERE intake_batch_id=intake.id AND entity_kind='DEVELOPMENT_PLACE' AND operation='UPSERT'
        AND feature_id=command.source_feature_id AND payload=intake.payload->'changes'->0
        AND reason_code=event.failure_code) THEN
      RAISE EXCEPTION 'quarantined command has no exact retained native change and reason';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER rockdev_place_mergin_command_receipt_valid BEFORE INSERT ON rockdev.place_mergin_command_receipts
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_place_mergin_command_receipt();

CREATE FUNCTION rockdev.validate_place_mergin_command_nonpublication_receipt()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, rockdev, public AS $$
DECLARE command rockdev.place_mergin_commands%ROWTYPE; event rockdev.place_mergin_command_events%ROWTYPE;
  project rockdev.mergin_projects%ROWTYPE; previous_event rockdev.place_mergin_command_events%ROWTYPE;
  evidence jsonb:=NEW.proof; files jsonb; file jsonb; file_path text; last_path text; marker_path text;
BEGIN
  SELECT * INTO STRICT command FROM rockdev.place_mergin_commands WHERE id=NEW.command_id;
  SELECT * INTO STRICT event FROM rockdev.place_mergin_command_events WHERE id=NEW.event_id AND command_id=NEW.command_id;
  SELECT * INTO STRICT previous_event FROM rockdev.place_mergin_command_events WHERE id=event.previous_event_id;
  SELECT * INTO STRICT project FROM rockdev.mergin_projects WHERE id=command.source_project_id;
  IF current_user NOT IN ('rockdev_mergin_worker','rockdev_owner') OR event.status<>'failed' OR event.actor_service IS DISTINCT FROM 'mergin-intake'
    OR previous_event.status<>'publishing' OR event.source_project_version IS NOT NULL OR event.failure_code IS DISTINCT FROM 'native_version_consumed'
    OR NEW.conflicting_project_version IS DISTINCT FROM command.expected_source_project_version+1
    OR event.detail IS DISTINCT FROM jsonb_build_object('failureCode','native_version_consumed',
      'nonpublicationProofSha256',NEW.proof_sha256,'conflictingProjectVersion',NEW.conflicting_project_version)
    OR EXISTS(SELECT 1 FROM rockdev.place_mergin_command_receipts WHERE command_id=command.id) THEN
    RAISE EXCEPTION 'nonpublication receipt must resolve only its exact unpublished attempt';
  END IF;
  IF (evidence-'request'-'previous'-'manifest'-'changes') IS DISTINCT FROM jsonb_build_object('schemaVersion',1,
      'contract','topomare.rockdev.place-command-nonpublication.v1','nativeProtocol','mergin-ce-2025.7.3',
      'versionManifestSha256',evidence->'versionManifestSha256','sourceGeoPackageSha256',evidence->'sourceGeoPackageSha256')
    OR jsonb_typeof(evidence->'sourceGeoPackageSha256') IS DISTINCT FROM 'string'
    OR (evidence->>'sourceGeoPackageSha256' ~ '^[a-f0-9]{64}$') IS NOT TRUE
    OR jsonb_typeof(evidence->'versionManifestSha256') IS DISTINCT FROM 'string'
    OR evidence->>'versionManifestSha256' IS DISTINCT FROM rockdev.canonical_json_sha256(evidence->'manifest')
    OR octet_length(convert_to(rockdev.canonical_json(evidence),'UTF8'))>16*1024*1024
    OR evidence->'request' IS DISTINCT FROM jsonb_build_object('commandId',command.id,'sourceProjectId',command.source_project_id,
      'sourceFeatureId',command.source_feature_id,'expectedSourceProjectVersion',command.expected_source_project_version,
      'requestSha256',command.request_sha256,'basisSha256',command.basis_sha256,'providerNamespace',project.provider_namespace,
      'expectedProjectId',project.upstream_project_id,'projectPath',project.project_path)
    OR ((evidence->'previous')-'files') IS DISTINCT FROM jsonb_build_object('projectId',project.upstream_project_id,
      'namespace',split_part(project.project_path,'/',1),'projectName',split_part(project.project_path,'/',2),'version','v'||command.expected_source_project_version::text)
    OR ((evidence->'manifest')-'files'-'author'-'created') IS DISTINCT FROM jsonb_build_object('schemaVersion',1,'projectId',project.upstream_project_id,
      'namespace',split_part(project.project_path,'/',1),'projectName',split_part(project.project_path,'/',2),'version','v'||NEW.conflicting_project_version::text)
    OR jsonb_typeof(evidence#>'{manifest,author}') IS DISTINCT FROM 'string' OR length(evidence#>>'{manifest,author}') NOT BETWEEN 1 AND 255
    OR (evidence#>>'{manifest,author}' ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$') IS NOT TRUE
    OR jsonb_typeof(evidence#>'{manifest,created}') IS DISTINCT FROM 'string' OR length(evidence#>>'{manifest,created}') NOT BETWEEN 1 AND 128
    OR evidence->'changes' IS DISTINCT FROM jsonb_build_object('added',evidence#>'{changes,added}',
      'updated',evidence#>'{changes,updated}','removed',evidence#>'{changes,removed}') THEN
    RAISE EXCEPTION 'native nonpublication proof identity or manifest digest differs';
  END IF;
  PERFORM (evidence#>>'{manifest,created}')::timestamptz;
  marker_path:='place-commands/'||command.id::text||'.json';
  FOREACH files IN ARRAY ARRAY[evidence#>'{previous,files}',evidence#>'{manifest,files}',
      evidence#>'{changes,added}',evidence#>'{changes,updated}',evidence#>'{changes,removed}'] LOOP
    IF jsonb_typeof(files) IS DISTINCT FROM 'array' OR jsonb_array_length(files)>100000 THEN
      RAISE EXCEPTION 'native nonpublication proof requires bounded complete file lists';
    END IF;
    last_path:=NULL;
    FOR file IN SELECT value FROM jsonb_array_elements(files) LOOP
      file_path:=file->>'path';
      IF file IS DISTINCT FROM jsonb_build_object('path',file->'path','size',file->'size','checksum',file->'checksum')
        OR jsonb_typeof(file->'path') IS DISTINCT FROM 'string' OR length(file_path) NOT BETWEEN 1 AND 4096
        OR file_path=marker_path OR position(chr(92) in file_path)>0 OR file_path ~ '[[:cntrl:]]'
        OR string_to_array(file_path,'/') && ARRAY['','.','..']
        OR (last_path IS NOT NULL AND file_path COLLATE "C"<=last_path COLLATE "C")
        OR jsonb_typeof(file->'size') IS DISTINCT FROM 'number' OR (file->>'size')::numeric NOT BETWEEN 0 AND 9007199254740991
        OR trunc((file->>'size')::numeric)<>(file->>'size')::numeric
        OR jsonb_typeof(file->'checksum') IS DISTINCT FROM 'string' OR (file->>'checksum' ~ '^[a-f0-9]{40}$') IS NOT TRUE THEN
        RAISE EXCEPTION 'nonpublication proof contains a marker, duplicate, unsorted or invalid file';
      END IF;
      last_path:=file_path;
    END LOOP;
  END LOOP;
  IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(evidence#>'{previous,files}') f WHERE f->>'path'='rockdev.gpkg')
    OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(evidence#>'{manifest,files}') f
      WHERE f->>'path'='rockdev.gpkg' AND (f->>'size')::bigint BETWEEN 1 AND 32*1024*1024)
    OR jsonb_array_length(evidence#>'{changes,added}')+jsonb_array_length(evidence#>'{changes,updated}')+jsonb_array_length(evidence#>'{changes,removed}')=0 THEN
    RAISE EXCEPTION 'nonpublication proof has no bounded source or finalized change';
  END IF;
  IF EXISTS(WITH old_files AS (SELECT f->>'path' AS path,f FROM jsonb_array_elements(evidence#>'{previous,files}') f),
    new_files AS (SELECT f->>'path' AS path,f FROM jsonb_array_elements(evidence#>'{manifest,files}') f),
    deltas AS (SELECT f->>'path' AS path,f,'ADDED' AS kind FROM jsonb_array_elements(evidence#>'{changes,added}') f
      UNION ALL SELECT f->>'path',f,'UPDATED' FROM jsonb_array_elements(evidence#>'{changes,updated}') f
      UNION ALL SELECT f->>'path',f,'REMOVED' FROM jsonb_array_elements(evidence#>'{changes,removed}') f)
    SELECT 1 FROM deltas GROUP BY path HAVING count(*)>1
    UNION ALL SELECT 1 FROM deltas d LEFT JOIN old_files o USING(path) LEFT JOIN new_files n USING(path)
      WHERE (d.kind='ADDED' AND (o.path IS NOT NULL OR d.f IS DISTINCT FROM n.f))
        OR (d.kind='UPDATED' AND (o.path IS NULL OR d.f IS DISTINCT FROM n.f))
        OR (d.kind='REMOVED' AND (n.path IS NOT NULL OR d.f IS DISTINCT FROM o.f))
    UNION ALL SELECT 1 FROM old_files o FULL JOIN new_files n USING(path) LEFT JOIN deltas d ON d.path=coalesce(o.path,n.path)
      WHERE (o.path IS NULL AND d.kind IS DISTINCT FROM 'ADDED') OR (n.path IS NULL AND d.kind IS DISTINCT FROM 'REMOVED')
        OR (o.path IS NOT NULL AND n.path IS NOT NULL AND o.f<>n.f AND d.kind IS DISTINCT FROM 'UPDATED')) THEN
    RAISE EXCEPTION 'native nonpublication snapshots and complete delta disagree';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER rockdev_place_mergin_command_nonpublication_valid BEFORE INSERT ON rockdev.place_mergin_command_nonpublication_receipts
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_place_mergin_command_nonpublication_receipt();

CREATE FUNCTION rockdev.require_place_mergin_command_receipt()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, rockdev, public AS $$
BEGIN
  IF (NEW.status IN ('committed','applied') OR (NEW.status = 'quarantined' AND NEW.source_project_version IS NOT NULL))
    AND NOT EXISTS (SELECT 1 FROM rockdev.place_mergin_command_receipts WHERE event_id = NEW.id) THEN
    RAISE EXCEPTION 'place command status and native receipt must commit atomically';
  END IF;
  IF NEW.status='committed' AND NEW.actor_service='mergin-intake'
    AND NOT EXISTS(SELECT 1 FROM rockdev.place_mergin_command_receipts WHERE command_id=NEW.command_id AND stage='RECONCILIATION') THEN
    RAISE EXCEPTION 'intake-recovered publication requires reconciliation in the same transaction';
  END IF;
  IF NEW.status='failed' AND NEW.actor_service='mergin-intake' THEN
    IF NOT EXISTS(SELECT 1 FROM rockdev.place_mergin_command_nonpublication_receipts WHERE event_id=NEW.id) THEN
      RAISE EXCEPTION 'native nonpublication failure and complete reader proof must commit atomically';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER rockdev_place_mergin_command_receipt_required
AFTER INSERT ON rockdev.place_mergin_command_events DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION rockdev.require_place_mergin_command_receipt();

CREATE FUNCTION rockdev.validate_place_action_detail()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, rockdev, public AS $$
DECLARE action_id uuid; place_id uuid; actor_id uuid; request_hash text; evidence_hash text;
  previous_revision bigint; resulting_revision bigint; action_time timestamptz; action_source text;
  detail_keys text[] := ARRAY['schemaVersion','contract','detailId','actionId','actionSource','placeId','actor','reason',
    'beforeAggregateRevision','afterAggregateRevision','requestSha256','sourceEvidenceSha256','occurredAt'];
BEGIN
  IF NEW.place_action_id IS NOT NULL THEN
    action_source := 'PLACE';
    SELECT id,target_place_id,actor_user_id,request_sha256,previous_aggregate_revision,aggregate_revision,occurred_at
      INTO STRICT action_id,place_id,actor_id,request_hash,previous_revision,resulting_revision,action_time
      FROM rockdev.place_actions WHERE id=NEW.place_action_id;
  ELSIF NEW.boulder_action_id IS NOT NULL THEN
    action_source := 'BOULDER';
    SELECT id,target_boulder_id,actor_user_id,request_sha256,previous_aggregate_revision,aggregate_revision,occurred_at
      INTO STRICT action_id,place_id,actor_id,request_hash,previous_revision,resulting_revision,action_time
      FROM rockdev.boulder_place_actions WHERE id=NEW.boulder_action_id;
  ELSIF NEW.correction_action_id IS NOT NULL THEN
    action_source := 'CORRECTION';
    SELECT id,coalesce(container_place_id,boulder_id),actor_user_id,request_sha256,expected_aggregate_revision,
      expected_aggregate_revision+1,occurred_at
      INTO STRICT action_id,place_id,actor_id,request_hash,previous_revision,resulting_revision,action_time
      FROM rockdev.place_correction_actions WHERE id=NEW.correction_action_id;
  ELSE
    action_source := 'MERGIN_COMMAND';
    SELECT id,coalesce(container_place_id,boulder_id),actor_user_id,request_sha256,expected_aggregate_revision,
      created_at,basis_sha256 INTO STRICT action_id,place_id,actor_id,request_hash,previous_revision,action_time,evidence_hash
      FROM rockdev.place_mergin_commands WHERE id=NEW.mergin_command_id;
    IF NEW.detail->>'reason' IS DISTINCT FROM (SELECT request->>'reason' FROM rockdev.place_mergin_commands WHERE id=action_id) THEN
      RAISE EXCEPTION 'command action detail changed the retained reason';
    END IF;
  END IF;
  IF (NEW.detail ?& detail_keys AND NEW.detail - detail_keys = '{}'::jsonb
    AND NEW.detail->'schemaVersion' = '1'::jsonb
    AND NEW.detail->>'contract' = 'topomare.rockdev.place-action-detail.v1'
    AND NEW.detail->>'detailId' = NEW.id::text AND NEW.detail->>'actionId' = action_id::text
    AND NEW.detail->>'placeId' = place_id::text AND NEW.detail->>'actionSource' = action_source
    AND NEW.detail->'actor' = jsonb_build_object('kind','PLATFORM_USER','subject',actor_id)
    AND NEW.detail->'beforeAggregateRevision' IS NOT DISTINCT FROM coalesce(to_jsonb(previous_revision),'null'::jsonb)
    AND NEW.detail->'afterAggregateRevision' IS NOT DISTINCT FROM coalesce(to_jsonb(resulting_revision),'null'::jsonb)
    AND NEW.detail->>'requestSha256' = request_hash
    AND NEW.detail->'sourceEvidenceSha256' IS NOT DISTINCT FROM coalesce(to_jsonb(evidence_hash),'null'::jsonb)
    AND jsonb_typeof(NEW.detail->'reason') = 'string' AND length(btrim(NEW.detail->>'reason')) BETWEEN 1 AND 2000
    AND NEW.detail->>'reason' = btrim(NEW.detail->>'reason')
    AND jsonb_typeof(NEW.detail->'occurredAt') = 'string' AND (NEW.detail->>'occurredAt')::timestamptz = action_time) IS NOT TRUE THEN
    RAISE EXCEPTION 'action detail must bind its exact retained action, actor and revisions';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER rockdev_place_action_detail_valid BEFORE INSERT ON rockdev.place_action_details
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_place_action_detail();

DO $immutable_workflows$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['detector_review_policy_versions','place_mergin_commands',
    'place_mergin_command_events','place_mergin_command_receipts','place_mergin_command_nonpublication_receipts','place_action_details'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change()',
      'rockdev_'||table_name||'_immutable',table_name);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change()',
      'rockdev_'||table_name||'_no_truncate',table_name);
  END LOOP;
END;
$immutable_workflows$;
REVOKE ALL ON FUNCTION rockdev.validate_detector_resolved_review_policy(), rockdev.place_mergin_command_basis(uuid,uuid),
  rockdev.validate_place_mergin_command(), rockdev.validate_place_mergin_command_event(), rockdev.initialize_place_mergin_command(),
  rockdev.audit_place_mergin_command_event(), rockdev.validate_place_mergin_command_receipt(), rockdev.require_place_mergin_command_receipt(),
  rockdev.validate_place_mergin_command_nonpublication_receipt(),
  rockdev.place_command_geometry(jsonb,text), rockdev.place_mergin_command_expected_result(rockdev.place_mergin_commands),
  rockdev.place_mergin_command_marker(rockdev.place_mergin_commands), rockdev.validate_place_action_detail(),
  rockdev.lock_place_command_source(text,uuid,bigint)
FROM PUBLIC;
DO $workflow_grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT ON rockdev.detector_review_policy_versions,rockdev.place_mergin_command_receipts,
      rockdev.current_place_mergin_command_status TO rockdev_api;
    GRANT SELECT,INSERT ON rockdev.place_mergin_commands,rockdev.place_mergin_command_events,rockdev.place_action_details TO rockdev_api;
    GRANT EXECUTE ON FUNCTION rockdev.place_mergin_command_basis(uuid,uuid) TO rockdev_api;
    GRANT EXECUTE ON FUNCTION rockdev.place_command_geometry(jsonb,text) TO rockdev_api;
    GRANT EXECUTE ON FUNCTION rockdev.lock_place_command_source(text,uuid,bigint) TO rockdev_api;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='rockdev_mergin_worker') THEN
    GRANT SELECT ON rockdev.place_mergin_commands,rockdev.current_place_mergin_command_status TO rockdev_mergin_worker;
    GRANT SELECT,INSERT ON rockdev.place_mergin_command_events,rockdev.place_mergin_command_receipts,rockdev.place_action_details TO rockdev_mergin_worker;
    GRANT SELECT,INSERT ON rockdev.place_mergin_command_nonpublication_receipts TO rockdev_mergin_worker;
    GRANT EXECUTE ON FUNCTION rockdev.place_mergin_command_basis(uuid,uuid) TO rockdev_mergin_worker;
    GRANT EXECUTE ON FUNCTION rockdev.lock_place_command_source(text,uuid,bigint) TO rockdev_mergin_worker;
    -- Existing Boulder cutover triggers read this one column on every update.
    GRANT SELECT (epoch) ON rockdev.hierarchy_epoch_cutovers TO rockdev_mergin_worker;
    GRANT EXECUTE ON FUNCTION rockdev.place_command_geometry(jsonb,text),
      rockdev.place_mergin_command_expected_result(rockdev.place_mergin_commands),
      rockdev.place_mergin_command_marker(rockdev.place_mergin_commands) TO rockdev_mergin_worker;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='rockdev_operator') THEN
    GRANT SELECT ON rockdev.detector_review_policy_versions,rockdev.place_mergin_commands,rockdev.place_mergin_command_events,
      rockdev.place_mergin_command_receipts,rockdev.place_mergin_command_nonpublication_receipts,
      rockdev.place_action_details,rockdev.current_place_mergin_command_status TO rockdev_operator;
  END IF;
END;
$workflow_grants$;
-- Field-v2 intake must retain rejected unified places using their real source
-- kind. Preserve every historical field-v1 quarantine kind.
ALTER TABLE rockdev.quarantined_changes DROP CONSTRAINT quarantined_changes_entity_kind_check;
ALTER TABLE rockdev.quarantined_changes ADD CONSTRAINT quarantined_changes_entity_kind_check
  CHECK (entity_kind IN ('AREA','SITE','BOULDER','PHOTO_SUBMISSION','DEVELOPMENT_PLACE'));

-- An original author may lose membership after committing a command. Only its
-- exact retained native publication may bypass active membership for intake;
-- the final disposition is constrained below and cannot apply revoked work.
CREATE FUNCTION rockdev.is_retained_place_command_intake(intake rockdev.intake_batches)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,rockdev,public AS $$
  SELECT EXISTS(SELECT 1 FROM rockdev.place_mergin_commands command
    JOIN rockdev.place_mergin_command_receipts receipt ON receipt.command_id=command.id AND receipt.stage='PUBLICATION'
    JOIN rockdev.mergin_account_projections account ON account.user_id=command.actor_user_id
    WHERE intake.provenance_kind='MERGIN_NATIVE_GPKG_V1' AND intake.field_schema_version='rockdev-field-v2'
      AND intake.source_change_kind='UPDATED' AND intake.change_count=1
      AND command.source_project_id=intake.project_id AND command.actor_user_id=intake.actor_user_id
      AND account.mergin_username=intake.mergin_author
      AND intake.project_version=command.expected_source_project_version+1 AND receipt.source_project_version=intake.project_version
      AND receipt.source_geopackage_sha256=intake.source_geopackage_sha256
      AND intake.payload->'publicationMarkers'=jsonb_build_array(jsonb_build_object('kind','PLACE_COMMAND','ledgerId',command.id,
        'path','place-commands/'||command.id::text||'.json',
        'size',octet_length(convert_to(rockdev.canonical_json(rockdev.place_mergin_command_marker(command)),'UTF8')),
        'sha1',encode(digest(convert_to(rockdev.canonical_json(rockdev.place_mergin_command_marker(command)),'UTF8'),'sha1'),'hex'),
        'sha256',receipt.marker_sha256))
      AND jsonb_typeof(intake.payload->'changes')='array' AND jsonb_array_length(intake.payload->'changes')=1
      AND intake.payload->'changes'->0 @> jsonb_build_object('operation','UPSERT','entityKind','DEVELOPMENT_PLACE','featureId',command.source_feature_id))
$$;

CREATE OR REPLACE FUNCTION rockdev.advance_mergin_project_cursor()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE registered_project rockdev.mergin_projects%ROWTYPE;
BEGIN
  SELECT * INTO registered_project FROM rockdev.mergin_projects WHERE id=NEW.project_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'unknown Mergin project %',NEW.project_id; END IF;
  IF NOT registered_project.enabled THEN RAISE EXCEPTION 'Mergin project % is disabled',NEW.project_id; END IF;
  IF NEW.field_schema_version<>registered_project.field_schema_version THEN RAISE EXCEPTION 'field schema version does not match registered project'; END IF;
  IF NEW.payload->>'providerNamespace' IS DISTINCT FROM registered_project.provider_namespace
    OR NEW.payload->>'upstreamProjectId' IS DISTINCT FROM registered_project.upstream_project_id::text
    OR NEW.payload->>'projectPath' IS DISTINCT FROM registered_project.project_path
    OR NEW.payload->>'projectVersion' IS DISTINCT FROM NEW.project_version::text
    OR NEW.payload->>'versionManifestSha256' IS DISTINCT FROM NEW.version_manifest_sha256
    OR NEW.payload->>'merginAuthor' IS DISTINCT FROM NEW.mergin_author THEN
    RAISE EXCEPTION 'Mergin intake payload does not match registered project provenance';
  END IF;
  IF NEW.provenance_kind='MERGIN_NATIVE_GPKG_V1'
    AND NEW.payload->>'fieldSchemaVersion' IS DISTINCT FROM registered_project.field_schema_version THEN
    RAISE EXCEPTION 'Mergin native GeoPackage field schema does not match registration';
  END IF;
  IF NEW.project_version<>registered_project.last_reconciled_version+1 THEN
    RAISE EXCEPTION 'Mergin project version gap: expected %, received %',registered_project.last_reconciled_version+1,NEW.project_version;
  END IF;
  IF NEW.provenance_kind='MERGIN_NATIVE_EMPTY_V0' THEN
    IF NEW.actor_user_id<>registered_project.registrar_user_id THEN RAISE EXCEPTION 'native Mergin v0 baseline actor must be the Topomare project registrar'; END IF;
  ELSIF NEW.provenance_kind='MERGIN_NATIVE_GPKG_V1' THEN
    IF NOT (NEW.project_version=1 AND NEW.source_change_kind='ADDED' AND NEW.change_count=0 AND NEW.applied_count=0 AND NEW.quarantined_count=0
      AND NEW.actor_user_id=registered_project.registrar_user_id AND EXISTS(SELECT 1 FROM rockdev.intake_batches baseline
        WHERE baseline.project_id=NEW.project_id AND baseline.project_version=0 AND baseline.provenance_kind='MERGIN_NATIVE_EMPTY_V0'
          AND baseline.outcome='APPLIED' AND baseline.actor_user_id=registered_project.registrar_user_id
          AND baseline.mergin_author=NEW.mergin_author AND baseline.finalized_at IS NOT NULL))
      AND NOT EXISTS(SELECT 1 FROM rockdev.mergin_project_memberships membership
        JOIN rockdev.mergin_account_projections account ON account.mergin_username=membership.mergin_username AND account.user_id=membership.user_id
        WHERE membership.project_id=NEW.project_id AND membership.mergin_username=NEW.mergin_author AND membership.user_id=NEW.actor_user_id
          AND membership.active AND account.active)
      AND NOT rockdev.is_retained_place_command_intake(NEW) THEN
      RAISE EXCEPTION 'Mergin author has no active project account projection';
    END IF;
  ELSE RAISE EXCEPTION 'unsupported Mergin intake provenance kind %',NEW.provenance_kind;
  END IF;
  UPDATE rockdev.mergin_projects SET last_reconciled_version=NEW.project_version,last_changeset_sha256=NEW.changeset_sha256,
    last_reconciled_at=NEW.reconciled_at,last_reconciled_batch_id=NEW.id WHERE id=NEW.project_id;
  RETURN NEW;
END;
$$;

CREATE FUNCTION rockdev.require_place_command_intake_disposition()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,rockdev,public AS $$
DECLARE intake rockdev.intake_batches%ROWTYPE; final_status text;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(NEW.payload->'publicationMarkers')='array'
    THEN NEW.payload->'publicationMarkers' ELSE '[]'::jsonb END) marker WHERE marker->>'kind'='PLACE_COMMAND') THEN RETURN NULL; END IF;
  SELECT * INTO STRICT intake FROM rockdev.intake_batches WHERE id=NEW.id;
  SELECT event.status INTO final_status FROM rockdev.place_mergin_command_receipts receipt
    JOIN rockdev.place_mergin_command_events event ON event.id=receipt.event_id
    WHERE receipt.intake_batch_id=intake.id AND receipt.stage='RECONCILIATION';
  IF intake.finalized_at IS NULL OR final_status IS NULL OR NOT rockdev.is_retained_place_command_intake(intake)
    OR (final_status='applied' AND (intake.outcome<>'APPLIED' OR intake.applied_count<>1 OR intake.quarantined_count<>0))
    OR (final_status='quarantined' AND (intake.outcome<>'APPLIED_WITH_QUARANTINE' OR intake.applied_count<>0 OR intake.quarantined_count<>1)) THEN
    RAISE EXCEPTION 'native command intake requires its exact atomic final reconciliation disposition';
  END IF;
  IF final_status='applied' AND NOT EXISTS(SELECT 1 FROM rockdev.mergin_project_memberships membership
    JOIN rockdev.mergin_account_projections account ON account.user_id=membership.user_id AND account.mergin_username=membership.mergin_username
    WHERE membership.project_id=intake.project_id AND membership.user_id=intake.actor_user_id AND membership.mergin_username=intake.mergin_author
      AND membership.active AND membership.role IN ('writer','editor') AND account.active) THEN
    RAISE EXCEPTION 'revoked native command may be quarantined but never applied';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER rockdev_place_command_intake_disposition_required
AFTER INSERT ON rockdev.intake_batches DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION rockdev.require_place_command_intake_disposition();
REVOKE ALL ON FUNCTION rockdev.is_retained_place_command_intake(rockdev.intake_batches),rockdev.require_place_command_intake_disposition() FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_mergin_worker') THEN
    GRANT EXECUTE ON FUNCTION rockdev.is_retained_place_command_intake(rockdev.intake_batches) TO rockdev_mergin_worker;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_operator') THEN
    GRANT EXECUTE ON FUNCTION rockdev.is_retained_place_command_intake(rockdev.intake_batches) TO rockdev_operator;
  END IF;
END $$;
