-- Active v2 place hierarchy. Legacy sites remain separate and immutable at
-- cutover; existing Boulder rows gain additive v2 parent/position fields so
-- protected media and topo foreign keys remain Boulder-only.

CREATE TYPE rockdev.place_kind AS ENUM ('REGION', 'AREA', 'SECTOR');
CREATE TYPE rockdev.place_lifecycle AS ENUM (
  'POTENTIAL_UNVISITED', 'SCOUTED', 'BUSTED',
  'DEVELOPMENT_STARTED', 'DEVELOPMENT_ADVANCED', 'ARCHIVED'
);
CREATE TYPE rockdev.place_footprint_mode AS ENUM ('AUTOMATIC', 'CURATED', 'PROVISIONAL');
CREATE TYPE rockdev.place_action_kind AS ENUM (
  'CONTAINER_CREATED', 'LIFECYCLE_TRANSITION', 'GEOMETRY_CONFIRMED',
  'AUTOMATIC_HULL_RECOMPUTED', 'AUTOMATIC_HULL_RETAINED_PROVISIONALLY',
  'CURATED_FOOTPRINT_AUTO_UNFROZEN', 'BOULDER_CREATED', 'BOULDER_POSITIONED',
  'BOULDER_RELOCATED', 'SUBTREE_REPARENTED', 'BOULDER_REPARENTED',
  'CHILD_SET_CHANGED'
);

CREATE TABLE rockdev.development_place_containers (
  id uuid PRIMARY KEY,
  kind rockdev.place_kind NOT NULL,
  parent_id uuid REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  depth smallint NOT NULL CHECK (depth BETWEEN 0 AND 31),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 240),
  lifecycle rockdev.place_lifecycle NOT NULL DEFAULT 'POTENTIAL_UNVISITED',
  label_point geometry(Point, 4326) NOT NULL,
  footprint geometry(Polygon, 4326) NOT NULL,
  footprint_mode rockdev.place_footprint_mode NOT NULL,
  aggregate_revision bigint NOT NULL DEFAULT 1 CHECK (aggregate_revision > 0),
  geometry_revision bigint NOT NULL DEFAULT 1 CHECK (geometry_revision > 0),
  source_kind text NOT NULL CHECK (source_kind IN ('DIRECT', 'MERGIN')),
  source_project_id text REFERENCES rockdev.mergin_projects(id) ON DELETE RESTRICT,
  source_feature_id uuid,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  tombstoned_at timestamptz,
  tombstoned_by uuid,
  tombstone_reason text,
  CHECK (ST_IsValid(footprint) AND NOT ST_IsEmpty(footprint)),
  CHECK (ST_NumInteriorRings(footprint) = 0),
  CHECK (ST_Covers(footprint, label_point)),
  CHECK (
    (kind = 'REGION' AND parent_id IS NULL AND depth = 0)
    OR (kind IN ('AREA', 'SECTOR') AND parent_id IS NOT NULL AND depth > 0)
  ),
  CHECK (
    (source_kind = 'DIRECT' AND source_project_id IS NULL AND source_feature_id IS NULL)
    OR (source_kind = 'MERGIN' AND source_project_id IS NOT NULL AND source_feature_id IS NOT NULL)
  ),
  CHECK (
    (tombstoned_at IS NULL AND tombstoned_by IS NULL AND tombstone_reason IS NULL)
    OR (tombstoned_at IS NOT NULL AND tombstoned_by IS NOT NULL
      AND tombstone_reason = 'user_confirmed_mistake')
  ),
  UNIQUE (source_project_id, source_feature_id)
);
CREATE INDEX rockdev_place_parent_idx
ON rockdev.development_place_containers (parent_id, kind, name, id)
WHERE tombstoned_at IS NULL;
CREATE INDEX rockdev_place_footprint_idx
ON rockdev.development_place_containers USING gist (footprint);
CREATE INDEX rockdev_place_name_trgm_idx
ON rockdev.development_place_containers USING gin (name gin_trgm_ops);

CREATE FUNCTION rockdev.validate_place_container_hierarchy()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  parent_kind rockdev.place_kind;
  parent_depth smallint;
BEGIN
  IF NEW.kind = 'REGION' THEN
    IF NEW.parent_id IS NOT NULL OR NEW.depth <> 0 THEN
      RAISE EXCEPTION 'Region has no parent and depth zero';
    END IF;
    RETURN NEW;
  END IF;

  SELECT kind, depth INTO parent_kind, parent_depth
  FROM rockdev.development_place_containers
  WHERE id = NEW.parent_id AND tombstoned_at IS NULL
  FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'place parent does not exist or is deleted';
  END IF;
  IF NEW.kind = 'AREA' AND parent_kind NOT IN ('REGION', 'AREA') THEN
    RAISE EXCEPTION 'Area parent must be a Region or Area';
  END IF;
  IF NEW.kind = 'SECTOR' AND parent_kind NOT IN ('AREA', 'SECTOR') THEN
    RAISE EXCEPTION 'Sector parent must be an Area or Sector';
  END IF;
  IF NEW.depth <> parent_depth + 1 OR NEW.depth > 31 THEN
    RAISE EXCEPTION 'place depth does not match its parent or exceeds the Boulder-safe limit';
  END IF;
  IF NEW.parent_id = NEW.id OR EXISTS (
    WITH RECURSIVE ancestors(id, parent_id, depth) AS (
      SELECT place.id, place.parent_id, 1
      FROM rockdev.development_place_containers AS place
      WHERE place.id = NEW.parent_id
      UNION ALL
      SELECT place.id, place.parent_id, ancestors.depth + 1
      FROM rockdev.development_place_containers AS place
      JOIN ancestors ON place.id = ancestors.parent_id
      WHERE ancestors.depth <= 32
    )
    SELECT 1 FROM ancestors WHERE id = NEW.id OR depth > 32
  ) THEN
    RAISE EXCEPTION 'place hierarchy cycle or excessive depth';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_place_hierarchy_valid
BEFORE INSERT OR UPDATE OF parent_id, kind, depth
ON rockdev.development_place_containers
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_place_container_hierarchy();

CREATE FUNCTION rockdev.protect_place_container_revision()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'v2 places use retained tombstones and cannot be deleted';
  END IF;
  IF OLD.id IS DISTINCT FROM NEW.id
     OR OLD.kind IS DISTINCT FROM NEW.kind
     OR OLD.source_kind IS DISTINCT FROM NEW.source_kind
     OR OLD.source_project_id IS DISTINCT FROM NEW.source_project_id
     OR OLD.source_feature_id IS DISTINCT FROM NEW.source_feature_id
     OR OLD.created_by IS DISTINCT FROM NEW.created_by
     OR OLD.created_at IS DISTINCT FROM NEW.created_at THEN
    RAISE EXCEPTION 'place identity and provenance are immutable';
  END IF;
  IF OLD.tombstoned_at IS NOT NULL AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'place tombstones are permanent';
  END IF;
  IF NEW.aggregate_revision <> OLD.aggregate_revision + 1 THEN
    RAISE EXCEPTION 'place aggregate revision advances exactly once per mutation';
  END IF;
  IF NEW.geometry_revision NOT IN (OLD.geometry_revision, OLD.geometry_revision + 1) THEN
    RAISE EXCEPTION 'place geometry revision cannot skip or regress';
  END IF;
  IF (NEW.label_point IS DISTINCT FROM OLD.label_point
      OR NEW.footprint IS DISTINCT FROM OLD.footprint
      OR NEW.footprint_mode IS DISTINCT FROM OLD.footprint_mode
      OR NEW.parent_id IS DISTINCT FROM OLD.parent_id)
     AND NEW.geometry_revision <> OLD.geometry_revision + 1 THEN
    RAISE EXCEPTION 'place geometry changes require a geometry revision';
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_place_container_protected
BEFORE UPDATE OR DELETE ON rockdev.development_place_containers
FOR EACH ROW EXECUTE FUNCTION rockdev.protect_place_container_revision();
CREATE TRIGGER rockdev_place_container_reject_truncate
BEFORE TRUNCATE ON rockdev.development_place_containers
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE TABLE rockdev.place_geometry_revisions (
  id uuid PRIMARY KEY,
  place_id uuid NOT NULL REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  geometry_revision bigint NOT NULL CHECK (geometry_revision > 0),
  label_point geometry(Point, 4326) NOT NULL,
  footprint geometry(Polygon, 4326) NOT NULL,
  footprint_mode rockdev.place_footprint_mode NOT NULL,
  basis jsonb NOT NULL CHECK (jsonb_typeof(basis) = 'object'),
  basis_sha256 text NOT NULL CHECK (basis_sha256 ~ '^[a-f0-9]{64}$'),
  actor_user_id uuid,
  actor_service text,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (place_id, geometry_revision),
  CHECK ((actor_user_id IS NULL) <> (actor_service IS NULL)),
  CHECK (ST_IsValid(footprint) AND ST_Covers(footprint, label_point))
);

CREATE TABLE rockdev.place_actions (
  id uuid PRIMARY KEY,
  mutation_id uuid NOT NULL,
  action_kind rockdev.place_action_kind NOT NULL,
  target_place_id uuid NOT NULL REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  response_snapshot jsonb NOT NULL CHECK (jsonb_typeof(response_snapshot) = 'object'),
  previous_aggregate_revision bigint CHECK (previous_aggregate_revision > 0),
  aggregate_revision bigint NOT NULL CHECK (aggregate_revision > 0),
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (actor_user_id, mutation_id),
  CHECK (previous_aggregate_revision IS NULL OR aggregate_revision = previous_aggregate_revision + 1)
);
CREATE INDEX rockdev_place_actions_target_idx
ON rockdev.place_actions (target_place_id, recorded_at DESC);

ALTER TABLE rockdev.boulders
  ALTER COLUMN site_id DROP NOT NULL,
  ADD COLUMN place_epoch smallint NOT NULL DEFAULT 1 CHECK (place_epoch IN (1, 2)),
  ADD COLUMN parent_place_id uuid REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  ADD COLUMN location geometry(Point, 4326),
  ADD COLUMN position_source text CHECK (position_source IN ('MANUAL', 'GPS', 'MERGIN', 'DETECTOR')),
  ADD COLUMN aggregate_revision bigint NOT NULL DEFAULT 1 CHECK (aggregate_revision > 0),
  ADD COLUMN geometry_revision bigint NOT NULL DEFAULT 1 CHECK (geometry_revision > 0),
  ADD COLUMN creation_origin text NOT NULL DEFAULT 'LEGACY' CHECK (
    creation_origin IN ('LEGACY', 'DIRECT', 'MERGIN', 'DETECTOR')
  ),
  ADD COLUMN originating_candidate_id uuid REFERENCES rockdev.detector_candidates(id) ON DELETE RESTRICT,
  ADD CONSTRAINT rockdev_boulder_epoch_shape CHECK (
    (place_epoch = 1 AND site_id IS NOT NULL AND parent_place_id IS NULL AND creation_origin = 'LEGACY')
    OR (place_epoch = 2 AND site_id IS NULL AND parent_place_id IS NOT NULL AND creation_origin <> 'LEGACY')
  ),
  ADD CONSTRAINT rockdev_boulder_position_complete CHECK (
    (location IS NULL AND position_source IS NULL)
    OR (location IS NOT NULL AND position_source IS NOT NULL AND NOT ST_IsEmpty(location))
  ),
  ADD CONSTRAINT rockdev_boulder_detector_origin_complete CHECK (
    (creation_origin = 'DETECTOR') = (originating_candidate_id IS NOT NULL)
  );
CREATE INDEX rockdev_boulders_parent_place_idx
ON rockdev.boulders (parent_place_id, name, id) WHERE place_epoch = 2 AND archived_at IS NULL;
CREATE INDEX rockdev_boulders_location_idx
ON rockdev.boulders USING gist (location) WHERE place_epoch = 2 AND location IS NOT NULL;

CREATE FUNCTION rockdev.validate_v2_boulder_parent()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  parent_kind rockdev.place_kind;
  parent_depth smallint;
BEGIN
  IF NEW.place_epoch <> 2 THEN
    RETURN NEW;
  END IF;
  SELECT kind, depth INTO parent_kind, parent_depth
  FROM rockdev.development_place_containers
  WHERE id = NEW.parent_place_id AND tombstoned_at IS NULL
  FOR KEY SHARE;
  IF NOT FOUND OR parent_kind <> 'SECTOR' THEN
    RAISE EXCEPTION 'v2 Boulder parent must be an active Sector';
  END IF;
  IF parent_depth + 1 > 32 THEN
    RAISE EXCEPTION 'v2 Boulder depth exceeds 32';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER rockdev_v2_boulder_parent_valid
BEFORE INSERT OR UPDATE OF parent_place_id, place_epoch ON rockdev.boulders
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_v2_boulder_parent();

CREATE FUNCTION rockdev.protect_v2_boulder_revision()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.place_epoch <> 2 THEN RETURN NEW; END IF;
  IF OLD.id IS DISTINCT FROM NEW.id
     OR OLD.place_epoch IS DISTINCT FROM NEW.place_epoch
     OR OLD.site_id IS DISTINCT FROM NEW.site_id
     OR OLD.creation_origin IS DISTINCT FROM NEW.creation_origin
     OR OLD.originating_candidate_id IS DISTINCT FROM NEW.originating_candidate_id
     OR OLD.created_by IS DISTINCT FROM NEW.created_by
     OR OLD.created_at IS DISTINCT FROM NEW.created_at
     OR OLD.source_project_id IS DISTINCT FROM NEW.source_project_id
     OR OLD.source_feature_id IS DISTINCT FROM NEW.source_feature_id THEN
    RAISE EXCEPTION 'v2 Boulder identity and provenance are immutable';
  END IF;
  IF OLD.tombstoned_at IS NOT NULL AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'v2 Boulder tombstones are permanent';
  END IF;
  IF NEW.aggregate_revision <> OLD.aggregate_revision + 1 THEN
    RAISE EXCEPTION 'v2 Boulder aggregate revision advances exactly once per mutation';
  END IF;
  IF NEW.geometry_revision NOT IN (OLD.geometry_revision, OLD.geometry_revision + 1) THEN
    RAISE EXCEPTION 'v2 Boulder geometry revision cannot skip or regress';
  END IF;
  IF (NEW.location IS DISTINCT FROM OLD.location
      OR NEW.position_source IS DISTINCT FROM OLD.position_source
      OR NEW.parent_place_id IS DISTINCT FROM OLD.parent_place_id)
     AND NEW.geometry_revision <> OLD.geometry_revision + 1 THEN
    RAISE EXCEPTION 'v2 Boulder geometry changes require a geometry revision';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER rockdev_v2_boulder_revision_protected
BEFORE UPDATE ON rockdev.boulders
FOR EACH ROW EXECUTE FUNCTION rockdev.protect_v2_boulder_revision();

REVOKE ALL ON FUNCTION
  rockdev.validate_place_container_hierarchy(),
  rockdev.protect_place_container_revision(),
  rockdev.validate_v2_boulder_parent(),
  rockdev.protect_v2_boulder_revision()
FROM PUBLIC;

CREATE TABLE rockdev.boulder_place_actions (
  id uuid PRIMARY KEY,
  mutation_id uuid NOT NULL,
  action_kind rockdev.place_action_kind NOT NULL CHECK (
    action_kind IN ('BOULDER_CREATED', 'BOULDER_POSITIONED', 'BOULDER_RELOCATED', 'BOULDER_REPARENTED')
  ),
  target_boulder_id uuid NOT NULL REFERENCES rockdev.boulders(id) ON DELETE RESTRICT,
  parent_place_id uuid NOT NULL REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  response_snapshot jsonb NOT NULL CHECK (jsonb_typeof(response_snapshot) = 'object'),
  previous_aggregate_revision bigint CHECK (previous_aggregate_revision > 0),
  aggregate_revision bigint NOT NULL CHECK (aggregate_revision > 0),
  geometry_revision bigint NOT NULL CHECK (geometry_revision > 0),
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (actor_user_id, mutation_id)
);

DO $immutable_triggers$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'place_geometry_revisions', 'place_actions', 'boulder_place_actions'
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
    -- DGT workers authenticate only at the API boundary and never receive a
    -- database credential. Reassert the three append-only writes omitted by
    -- migration 037 so the API can persist worker evidence without UPDATE,
    -- DELETE, or TRUNCATE authority.
    GRANT INSERT ON TABLE
      rockdev.dgt_catalog_snapshots,
      rockdev.dgt_collection_snapshots,
      rockdev.dgt_acquisition_claims
    TO rockdev_api;
    GRANT SELECT, INSERT, UPDATE ON TABLE
      rockdev.development_place_containers,
      rockdev.boulders
    TO rockdev_api;
    GRANT SELECT, INSERT ON TABLE
      rockdev.place_geometry_revisions,
      rockdev.place_actions,
      rockdev.boulder_place_actions
    TO rockdev_api;
  END IF;
END;
$conditional_grants$;
