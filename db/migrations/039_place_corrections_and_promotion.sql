-- Online/offline correction evidence, deterministic deletion policy, geometry
-- confirmation, and subtree promotion for active v2 places only.

CREATE TYPE rockdev.place_correction_kind AS ENUM ('RENAME', 'DELETE');
CREATE TYPE rockdev.place_management_blocker AS ENUM (
  'UNAUTHORIZED', 'SOURCE_OWNED', 'HAS_CHILD_PLACES', 'HAS_BOULDER_MEDIA',
  'HAS_BOULDER_TOPOS', 'HAS_ASSIGNMENTS', 'HAS_PROMOTION_WORK',
  'HAS_CATALOG_SUBMISSION', 'LEGACY_IMMUTABLE', 'MERGIN_DELETE_UNSUPPORTED',
  'ALREADY_DELETED'
);
CREATE TYPE rockdev.place_promotion_member_kind AS ENUM ('ANCESTOR', 'SELECTED', 'DESCENDANT');

ALTER TABLE rockdev.boulders
  ADD COLUMN tombstoned_at timestamptz,
  ADD COLUMN tombstoned_by uuid,
  ADD COLUMN tombstone_reason text,
  ADD CONSTRAINT rockdev_v2_boulder_tombstone_complete CHECK (
    (tombstoned_at IS NULL AND tombstoned_by IS NULL AND tombstone_reason IS NULL)
    OR (place_epoch = 2 AND tombstoned_at IS NOT NULL AND tombstoned_by IS NOT NULL
      AND tombstone_reason = 'user_confirmed_mistake')
  );

CREATE TABLE rockdev.place_correction_actions (
  id uuid PRIMARY KEY,
  mutation_id uuid NOT NULL,
  correction_kind rockdev.place_correction_kind NOT NULL,
  container_place_id uuid REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  boulder_id uuid REFERENCES rockdev.boulders(id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  expected_aggregate_revision bigint NOT NULL CHECK (expected_aggregate_revision > 0),
  previous_name text CHECK (length(btrim(previous_name)) BETWEEN 1 AND 240),
  resulting_name text CHECK (length(btrim(resulting_name)) BETWEEN 1 AND 240),
  response_snapshot jsonb NOT NULL CHECK (jsonb_typeof(response_snapshot) = 'object'),
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (actor_user_id, mutation_id),
  CHECK ((container_place_id IS NULL) <> (boulder_id IS NULL)),
  CHECK (
    (correction_kind = 'RENAME' AND previous_name IS NOT NULL AND resulting_name IS NOT NULL
      AND previous_name <> resulting_name)
    OR (correction_kind = 'DELETE' AND previous_name IS NULL AND resulting_name IS NULL)
  )
);
CREATE INDEX rockdev_place_corrections_container_idx
ON rockdev.place_correction_actions (container_place_id, occurred_at DESC)
WHERE container_place_id IS NOT NULL;
CREATE INDEX rockdev_place_corrections_boulder_idx
ON rockdev.place_correction_actions (boulder_id, occurred_at DESC)
WHERE boulder_id IS NOT NULL;

CREATE TABLE rockdev.place_management_evidence (
  id uuid PRIMARY KEY,
  request_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  container_place_id uuid REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  boulder_id uuid REFERENCES rockdev.boulders(id) ON DELETE RESTRICT,
  aggregate_revision bigint NOT NULL CHECK (aggregate_revision > 0),
  rename_mode text NOT NULL CHECK (rename_mode IN ('DIRECT', 'MERGIN_SYNC', 'NONE')),
  deletion_status text NOT NULL CHECK (deletion_status IN ('ALLOWED', 'BLOCKED')),
  blockers rockdev.place_management_blocker[] NOT NULL,
  evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence) = 'object'),
  evidence_sha256 text NOT NULL UNIQUE CHECK (evidence_sha256 ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((container_place_id IS NULL) <> (boulder_id IS NULL)),
  CHECK ((deletion_status = 'ALLOWED' AND cardinality(blockers) = 0)
    OR (deletion_status = 'BLOCKED' AND cardinality(blockers) > 0)),
  UNIQUE (actor_user_id, request_id)
);

CREATE TABLE rockdev.place_geometry_previews (
  id uuid PRIMARY KEY,
  mutation_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  parent_place_id uuid NOT NULL REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  parent_aggregate_revision bigint NOT NULL CHECK (parent_aggregate_revision > 0),
  child_revision_bindings jsonb NOT NULL CHECK (jsonb_typeof(child_revision_bindings) = 'array'),
  assignment_ids uuid[] NOT NULL,
  computed_label_point geometry(Point, 4326) NOT NULL,
  computed_footprint geometry(Polygon, 4326) NOT NULL,
  direct_sibling_subtree_ids uuid[] NOT NULL,
  basis jsonb NOT NULL CHECK (jsonb_typeof(basis) = 'object'),
  basis_sha256 text NOT NULL CHECK (basis_sha256 ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  CHECK (expires_at = created_at + interval '15 minutes'),
  CHECK (ST_IsValid(computed_footprint) AND ST_Covers(computed_footprint, computed_label_point)),
  UNIQUE (actor_user_id, mutation_id)
);

CREATE TABLE rockdev.place_geometry_confirmations (
  id uuid PRIMARY KEY,
  mutation_id uuid NOT NULL,
  preview_id uuid NOT NULL UNIQUE REFERENCES rockdev.place_geometry_previews(id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  recomputed_basis_sha256 text NOT NULL CHECK (recomputed_basis_sha256 ~ '^[a-f0-9]{64}$'),
  resulting_place_id uuid NOT NULL REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (actor_user_id, mutation_id)
);

CREATE TABLE rockdev.place_promotion_snapshots_v2 (
  id uuid PRIMARY KEY,
  mutation_id uuid NOT NULL,
  selected_container_place_id uuid REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  selected_boulder_id uuid REFERENCES rockdev.boulders(id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  selected_aggregate_revision bigint NOT NULL CHECK (selected_aggregate_revision > 0),
  canonical_payload jsonb NOT NULL CHECK (jsonb_typeof(canonical_payload) = 'object'),
  snapshot_sha256 text NOT NULL UNIQUE CHECK (snapshot_sha256 ~ '^[a-f0-9]{64}$'),
  sealed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (actor_user_id, mutation_id),
  CHECK ((selected_container_place_id IS NULL) <> (selected_boulder_id IS NULL))
);

CREATE TABLE rockdev.place_promotion_snapshot_members_v2 (
  snapshot_id uuid NOT NULL REFERENCES rockdev.place_promotion_snapshots_v2(id) ON DELETE RESTRICT,
  ordinal integer NOT NULL CHECK (ordinal >= 0),
  member_kind rockdev.place_promotion_member_kind NOT NULL,
  container_place_id uuid REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  boulder_id uuid REFERENCES rockdev.boulders(id) ON DELETE RESTRICT,
  aggregate_revision bigint NOT NULL CHECK (aggregate_revision > 0),
  geometry_revision bigint NOT NULL CHECK (geometry_revision > 0),
  member_sha256 text NOT NULL CHECK (member_sha256 ~ '^[a-f0-9]{64}$'),
  PRIMARY KEY (snapshot_id, ordinal),
  CHECK ((container_place_id IS NULL) <> (boulder_id IS NULL))
);

CREATE TABLE rockdev.place_catalog_submissions_v2 (
  id uuid PRIMARY KEY,
  snapshot_id uuid NOT NULL UNIQUE REFERENCES rockdev.place_promotion_snapshots_v2(id) ON DELETE RESTRICT,
  request_id uuid NOT NULL UNIQUE,
  proposal_id uuid NOT NULL UNIQUE,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  response_sha256 text NOT NULL CHECK (response_sha256 ~ '^[a-f0-9]{64}$'),
  rockdb_endpoint_version text NOT NULL CHECK (rockdb_endpoint_version = 'v1'),
  submitted_by uuid NOT NULL,
  submitted_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE FUNCTION rockdev.v2_place_has_blocked_ancestor(target_parent_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
STRICT
AS $$
  WITH RECURSIVE ancestors AS (
    SELECT id, parent_id, lifecycle, tombstoned_at, 1 AS depth
    FROM rockdev.development_place_containers
    WHERE id = target_parent_id
    UNION ALL
    SELECT parent.id, parent.parent_id, parent.lifecycle, parent.tombstoned_at, ancestors.depth + 1
    FROM rockdev.development_place_containers AS parent
    JOIN ancestors ON parent.id = ancestors.parent_id
    WHERE ancestors.depth <= 32
  )
  SELECT coalesce(bool_or(
    lifecycle IN ('BUSTED', 'ARCHIVED') OR tombstoned_at IS NOT NULL
  ), true)
  FROM ancestors
$$;

CREATE FUNCTION rockdev.derive_place_automatic_footprint(target_place_id uuid)
RETURNS geometry(Polygon, 4326)
LANGUAGE sql
STABLE
STRICT
AS $$
  WITH RECURSIVE descendants AS (
    SELECT id FROM rockdev.development_place_containers WHERE id = target_place_id
    UNION ALL
    SELECT child.id
    FROM rockdev.development_place_containers AS child
    JOIN descendants AS parent ON child.parent_id = parent.id
    WHERE child.tombstoned_at IS NULL
  ), located AS (
    SELECT ST_Transform(boulder.location, 3763) AS location
    FROM rockdev.boulders AS boulder
    WHERE boulder.place_epoch = 2
      AND boulder.parent_place_id IN (SELECT id FROM descendants)
      AND boulder.location IS NOT NULL
      AND boulder.archived_at IS NULL
      AND boulder.tombstoned_at IS NULL
  )
  SELECT ST_Transform(
    ST_Buffer(ST_ConvexHull(ST_Collect(location)), 25)::geometry(Polygon, 3763),
    4326
  )::geometry(Polygon, 4326)
  FROM located
$$;

CREATE FUNCTION rockdev.reject_v2_work_under_blocked_ancestor()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  target_parent uuid;
BEGIN
  IF TG_TABLE_NAME = 'development_place_containers' THEN
    target_parent := NEW.parent_id;
  ELSIF TG_TABLE_NAME = 'boulders' THEN
    IF NEW.place_epoch <> 2 THEN RETURN NEW; END IF;
    target_parent := NEW.parent_place_id;
  ELSE
    SELECT boulder.parent_place_id INTO target_parent
    FROM rockdev.boulders AS boulder
    WHERE boulder.id = NEW.boulder_id AND boulder.place_epoch = 2;
    IF NOT FOUND THEN RETURN NEW; END IF;
  END IF;
  IF target_parent IS NOT NULL AND rockdev.v2_place_has_blocked_ancestor(target_parent) THEN
    RAISE EXCEPTION 'busted, archived, or deleted ancestor blocks v2 descendant work';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_container_insert_ancestor_guard
BEFORE INSERT ON rockdev.development_place_containers
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_v2_work_under_blocked_ancestor();
CREATE TRIGGER rockdev_boulder_v2_insert_ancestor_guard
BEFORE INSERT ON rockdev.boulders
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_v2_work_under_blocked_ancestor();
CREATE TRIGGER rockdev_boulder_v2_position_ancestor_guard
BEFORE UPDATE OF location, parent_place_id ON rockdev.boulders
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_v2_work_under_blocked_ancestor();
CREATE TRIGGER rockdev_photo_v2_ancestor_guard
BEFORE INSERT ON rockdev.photo_upload_intents
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_v2_work_under_blocked_ancestor();
CREATE TRIGGER rockdev_photo_submission_v2_ancestor_guard
BEFORE INSERT OR UPDATE OF boulder_id ON rockdev.photo_submissions
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_v2_work_under_blocked_ancestor();

REVOKE ALL ON FUNCTION
  rockdev.v2_place_has_blocked_ancestor(uuid),
  rockdev.derive_place_automatic_footprint(uuid),
  rockdev.reject_v2_work_under_blocked_ancestor()
FROM PUBLIC;

DO $immutable_triggers$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'place_correction_actions', 'place_management_evidence', 'place_geometry_previews',
    'place_geometry_confirmations', 'place_promotion_snapshots_v2',
    'place_promotion_snapshot_members_v2', 'place_catalog_submissions_v2'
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

DO $conditional_grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_api') THEN
    GRANT SELECT, INSERT ON TABLE
      rockdev.place_correction_actions,
      rockdev.place_management_evidence,
      rockdev.place_geometry_previews,
      rockdev.place_geometry_confirmations,
      rockdev.place_promotion_snapshots_v2,
      rockdev.place_promotion_snapshot_members_v2,
      rockdev.place_catalog_submissions_v2
    TO rockdev_api;
    GRANT EXECUTE ON FUNCTION
      rockdev.v2_place_has_blocked_ancestor(uuid),
      rockdev.derive_place_automatic_footprint(uuid)
    TO rockdev_api;
  END IF;
END;
$conditional_grants$;
