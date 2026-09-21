-- Versioned characteristics and curated parking/approach working state.
-- Access lines are route-owned; only parking may be shared across places.

CREATE TYPE rockdev.characteristic_key AS ENUM (
  'LANDING', 'HIGHBALL', 'TIDE_DEPENDENT',
  'APPROACH_DISTANCE', 'APPROACH_STEEPNESS', 'APPROACH_SAFETY'
);
CREATE TYPE rockdev.characteristic_source AS ENUM ('WEB', 'FIELD');
CREATE TYPE rockdev.access_geometry_source AS ENUM ('MANUAL', 'GPS', 'GPX', 'OSM');
CREATE TYPE rockdev.approach_leg_direction AS ENUM ('BOTH', 'A_TO_B', 'B_TO_A');

CREATE TABLE rockdev.access_parkings (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 240),
  location geometry(Point, 4326) NOT NULL CHECK (NOT ST_IsEmpty(location)),
  capacity bigint CHECK (capacity BETWEEN 1 AND 9007199254740991),
  notes text CHECK (length(notes) <= 10000),
  provenance jsonb NOT NULL CHECK (
    jsonb_typeof(provenance) = 'object'
    AND provenance ? 'source'
    AND provenance->>'source' IN ('MANUAL','GPS','GPX','OSM')
    AND octet_length(convert_to(provenance::text, 'UTF8')) <= 65536
  ),
  aggregate_revision bigint NOT NULL DEFAULT 1 CHECK (aggregate_revision BETWEEN 1 AND 9007199254740991),
  geometry_revision bigint NOT NULL DEFAULT 1 CHECK (geometry_revision BETWEEN 1 AND 9007199254740991),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  tombstoned_at timestamptz,
  tombstoned_by uuid,
  tombstone_reason text,
  CHECK ((tombstoned_at IS NULL AND tombstoned_by IS NULL AND tombstone_reason IS NULL)
    OR (tombstoned_at IS NOT NULL AND tombstoned_by IS NOT NULL AND length(btrim(tombstone_reason)) BETWEEN 1 AND 2000))
);
CREATE INDEX access_parkings_location_idx ON rockdev.access_parkings USING gist(location);
CREATE INDEX access_parkings_name_idx ON rockdev.access_parkings USING gin(name gin_trgm_ops);

CREATE TABLE rockdev.access_parking_place_links (
  parking_id uuid NOT NULL REFERENCES rockdev.access_parkings(id) ON DELETE RESTRICT,
  place_id uuid NOT NULL REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  linked_by uuid NOT NULL,
  linked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (parking_id, place_id)
);
CREATE INDEX access_parking_place_links_place_idx ON rockdev.access_parking_place_links(place_id, parking_id);

CREATE FUNCTION rockdev.validate_access_parking_place_link() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM rockdev.development_place_containers place
    WHERE place.id=NEW.place_id AND place.kind IN ('AREA','SECTOR')
      AND place.tombstoned_at IS NULL AND place.lifecycle <> 'ARCHIVED'
  ) THEN
    RAISE EXCEPTION 'parking links require an active Area or Sector';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM rockdev.access_parkings parking
    WHERE parking.id=NEW.parking_id AND parking.tombstoned_at IS NULL) THEN
    RAISE EXCEPTION 'parking link requires an active parking record';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER access_parking_place_link_valid
BEFORE INSERT OR UPDATE ON rockdev.access_parking_place_links
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_access_parking_place_link();

CREATE TABLE rockdev.sector_access_points (
  id uuid PRIMARY KEY,
  sector_id uuid NOT NULL REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 240),
  location geometry(Point, 4326) NOT NULL CHECK (NOT ST_IsEmpty(location)),
  notes text CHECK (length(notes) <= 10000),
  provenance jsonb NOT NULL CHECK (
    jsonb_typeof(provenance) = 'object'
    AND provenance ? 'source'
    AND provenance->>'source' IN ('MANUAL','GPS','GPX','OSM')
    AND octet_length(convert_to(provenance::text, 'UTF8')) <= 65536
  ),
  aggregate_revision bigint NOT NULL DEFAULT 1 CHECK (aggregate_revision BETWEEN 1 AND 9007199254740991),
  geometry_revision bigint NOT NULL DEFAULT 1 CHECK (geometry_revision BETWEEN 1 AND 9007199254740991),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  tombstoned_at timestamptz,
  tombstoned_by uuid,
  tombstone_reason text,
  CHECK ((tombstoned_at IS NULL AND tombstoned_by IS NULL AND tombstone_reason IS NULL)
    OR (tombstoned_at IS NOT NULL AND tombstoned_by IS NOT NULL AND length(btrim(tombstone_reason)) BETWEEN 1 AND 2000))
);
CREATE INDEX sector_access_points_sector_idx ON rockdev.sector_access_points(sector_id, name, id);
CREATE INDEX sector_access_points_location_idx ON rockdev.sector_access_points USING gist(location);

CREATE FUNCTION rockdev.validate_sector_access_point() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM rockdev.development_place_containers sector
    WHERE sector.id=NEW.sector_id AND sector.kind='SECTOR'
      AND sector.tombstoned_at IS NULL AND sector.lifecycle <> 'ARCHIVED'
      AND ST_Covers(sector.footprint, NEW.location)
  ) THEN
    RAISE EXCEPTION 'access point must be covered by its active Sector';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER sector_access_point_valid
BEFORE INSERT OR UPDATE OF sector_id, location ON rockdev.sector_access_points
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_sector_access_point();

CREATE TABLE rockdev.approach_routes (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 240),
  parking_id uuid NOT NULL REFERENCES rockdev.access_parkings(id) ON DELETE RESTRICT,
  destination_access_point_id uuid REFERENCES rockdev.sector_access_points(id) ON DELETE RESTRICT,
  destination_boulder_id uuid REFERENCES rockdev.boulders(id) ON DELETE RESTRICT,
  estimated_minutes integer CHECK (estimated_minutes BETWEEN 1 AND 1440),
  notes text CHECK (length(notes) <= 10000),
  provenance jsonb NOT NULL CHECK (
    jsonb_typeof(provenance) = 'object'
    AND provenance ? 'source'
    AND provenance->>'source' IN ('MANUAL','GPS','GPX','OSM')
    AND octet_length(convert_to(provenance::text, 'UTF8')) <= 65536
  ),
  geometry geometry(LineString, 4326) NOT NULL,
  distance_metres double precision NOT NULL CHECK (distance_metres > 0 AND distance_metres <= 1000000),
  availability text NOT NULL DEFAULT 'AVAILABLE' CHECK (availability IN ('AVAILABLE','NEEDS_REPAIR')),
  aggregate_revision bigint NOT NULL DEFAULT 1 CHECK (aggregate_revision BETWEEN 1 AND 9007199254740991),
  geometry_revision bigint NOT NULL DEFAULT 1 CHECK (geometry_revision BETWEEN 1 AND 9007199254740991),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  tombstoned_at timestamptz,
  tombstoned_by uuid,
  tombstone_reason text,
  CHECK ((destination_access_point_id IS NOT NULL)::integer + (destination_boulder_id IS NOT NULL)::integer = 1),
  CHECK (NOT ST_IsEmpty(geometry) AND ST_NPoints(geometry) BETWEEN 2 AND 4096),
  CHECK ((tombstoned_at IS NULL AND tombstoned_by IS NULL AND tombstone_reason IS NULL)
    OR (tombstoned_at IS NOT NULL AND tombstoned_by IS NOT NULL AND length(btrim(tombstone_reason)) BETWEEN 1 AND 2000))
);
CREATE INDEX approach_routes_parking_idx ON rockdev.approach_routes(parking_id, distance_metres, id)
  WHERE tombstoned_at IS NULL;
CREATE INDEX approach_routes_access_point_idx ON rockdev.approach_routes(destination_access_point_id, distance_metres, id)
  WHERE tombstoned_at IS NULL;
CREATE INDEX approach_routes_boulder_idx ON rockdev.approach_routes(destination_boulder_id, distance_metres, id)
  WHERE tombstoned_at IS NULL;
CREATE INDEX approach_routes_geometry_idx ON rockdev.approach_routes USING gist(geometry);

CREATE TABLE rockdev.approach_route_legs (
  route_id uuid NOT NULL REFERENCES rockdev.approach_routes(id) ON DELETE RESTRICT,
  leg_id uuid NOT NULL,
  sequence integer NOT NULL CHECK (sequence BETWEEN 0 AND 127),
  from_endpoint jsonb NOT NULL CHECK (jsonb_typeof(from_endpoint)='object' AND octet_length(convert_to(from_endpoint::text,'UTF8')) <= 1024),
  to_endpoint jsonb NOT NULL CHECK (jsonb_typeof(to_endpoint)='object' AND octet_length(convert_to(to_endpoint::text,'UTF8')) <= 1024),
  direction rockdev.approach_leg_direction NOT NULL,
  geometry geometry(LineString, 4326) NOT NULL CHECK (NOT ST_IsEmpty(geometry) AND ST_NPoints(geometry) BETWEEN 2 AND 4096),
  PRIMARY KEY (route_id, leg_id),
  UNIQUE (route_id, sequence)
);
CREATE INDEX approach_route_legs_geometry_idx ON rockdev.approach_route_legs USING gist(geometry);

CREATE TABLE rockdev.subject_characteristics (
  container_place_id uuid REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  boulder_id uuid REFERENCES rockdev.boulders(id) ON DELETE RESTRICT,
  topo_line_id uuid REFERENCES rockdev.topo_lines(id) ON DELETE RESTRICT,
  approach_route_id uuid REFERENCES rockdev.approach_routes(id) ON DELETE RESTRICT,
  subject_kind text GENERATED ALWAYS AS (CASE
    WHEN container_place_id IS NOT NULL THEN 'CONTAINER_PLACE'
    WHEN boulder_id IS NOT NULL THEN 'BOULDER'
    WHEN topo_line_id IS NOT NULL THEN 'TOPO_LINE'
    ELSE 'APPROACH_ROUTE' END) STORED,
  subject_id uuid GENERATED ALWAYS AS (coalesce(container_place_id,boulder_id,topo_line_id,approach_route_id)) STORED,
  key rockdev.characteristic_key NOT NULL,
  value_schema_version integer NOT NULL CHECK (value_schema_version > 0),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload)='object' AND octet_length(convert_to(payload::text,'UTF8')) <= 16384),
  observer_user_id uuid NOT NULL,
  observed_at timestamptz NOT NULL,
  source rockdev.characteristic_source NOT NULL,
  basis_geometry_revision bigint CHECK (basis_geometry_revision > 0),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','STALE')),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((container_place_id IS NOT NULL)::integer + (boulder_id IS NOT NULL)::integer
    + (topo_line_id IS NOT NULL)::integer + (approach_route_id IS NOT NULL)::integer = 1),
  CHECK (key <> 'APPROACH_DISTANCE'),
  CHECK ((approach_route_id IS NULL AND basis_geometry_revision IS NULL AND status='ACTIVE')
    OR (approach_route_id IS NOT NULL AND basis_geometry_revision IS NOT NULL))
);
CREATE UNIQUE INDEX subject_characteristics_subject_key_idx
  ON rockdev.subject_characteristics(subject_kind, subject_id, key);
CREATE INDEX subject_characteristics_filter_idx ON rockdev.subject_characteristics(key, (payload->>'stars'))
  WHERE status='ACTIVE';
CREATE INDEX subject_characteristics_payload_idx ON rockdev.subject_characteristics USING gin(payload jsonb_path_ops)
  WHERE status='ACTIVE';

CREATE TABLE rockdev.characteristic_mutations (
  mutation_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  subject_kind text NOT NULL CHECK (subject_kind IN ('CONTAINER_PLACE','BOULDER','TOPO_LINE','APPROACH_ROUTE')),
  subject_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  expected_revision bigint NOT NULL CHECK (expected_revision > 0),
  resulting_revision bigint NOT NULL CHECK (resulting_revision = expected_revision + 1),
  observed_at timestamptz NOT NULL,
  before_values jsonb NOT NULL CHECK (jsonb_typeof(before_values)='array'),
  after_values jsonb NOT NULL CHECK (jsonb_typeof(after_values)='array'),
  response_snapshot jsonb NOT NULL CHECK (jsonb_typeof(response_snapshot)='object'),
  invalidation_reason text,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (actor_user_id, mutation_id)
);
CREATE INDEX characteristic_mutations_subject_idx
  ON rockdev.characteristic_mutations(subject_kind, subject_id, recorded_at DESC);
CREATE TRIGGER characteristic_mutations_immutable BEFORE UPDATE OR DELETE ON rockdev.characteristic_mutations
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER characteristic_mutations_no_truncate BEFORE TRUNCATE ON rockdev.characteristic_mutations
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE TABLE rockdev.access_mutations (
  mutation_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  resource_kind text NOT NULL CHECK (resource_kind IN ('PARKING','SECTOR_ACCESS_POINT','APPROACH_ROUTE')),
  resource_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  expected_revision bigint,
  resulting_revision bigint NOT NULL CHECK (resulting_revision > 0),
  observed_at timestamptz NOT NULL,
  before_value jsonb,
  after_value jsonb NOT NULL CHECK (jsonb_typeof(after_value)='object'),
  response_snapshot jsonb NOT NULL CHECK (jsonb_typeof(response_snapshot)='object'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (actor_user_id, mutation_id),
  CHECK (expected_revision IS NULL OR resulting_revision=expected_revision+1)
);
CREATE INDEX access_mutations_resource_idx ON rockdev.access_mutations(resource_kind, resource_id, recorded_at DESC);
CREATE TRIGGER access_mutations_immutable BEFORE UPDATE OR DELETE ON rockdev.access_mutations
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER access_mutations_no_truncate BEFORE TRUNCATE ON rockdev.access_mutations
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE TABLE rockdev.catalog_entity_bindings_v3 (
  resource_kind text NOT NULL CHECK (resource_kind IN ('CONTAINER_PLACE','BOULDER','TOPO_LINE','PARKING','SECTOR_ACCESS_POINT','APPROACH_ROUTE')),
  resource_id uuid NOT NULL,
  catalog_entity_id uuid NOT NULL,
  catalog_version bigint NOT NULL CHECK (catalog_version > 0),
  proposal_id uuid NOT NULL,
  proposal_payload_sha256 text NOT NULL CHECK (proposal_payload_sha256 ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (resource_kind, resource_id),
  UNIQUE (catalog_entity_id)
);

CREATE FUNCTION rockdev.protect_access_revision() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'access records use retained tombstones'; END IF;
  IF OLD.tombstoned_at IS NOT NULL AND NEW IS DISTINCT FROM OLD THEN RAISE EXCEPTION 'access tombstones are permanent'; END IF;
  IF NEW.aggregate_revision <> OLD.aggregate_revision + 1 THEN RAISE EXCEPTION 'access aggregate revision advances exactly once'; END IF;
  IF NEW.geometry_revision NOT IN (OLD.geometry_revision, OLD.geometry_revision+1) THEN RAISE EXCEPTION 'access geometry revision cannot skip'; END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END;
$$;
CREATE TRIGGER access_parkings_revision BEFORE UPDATE OR DELETE ON rockdev.access_parkings
FOR EACH ROW EXECUTE FUNCTION rockdev.protect_access_revision();
CREATE TRIGGER sector_access_points_revision BEFORE UPDATE OR DELETE ON rockdev.sector_access_points
FOR EACH ROW EXECUTE FUNCTION rockdev.protect_access_revision();
CREATE TRIGGER approach_routes_revision BEFORE UPDATE OR DELETE ON rockdev.approach_routes
FOR EACH ROW EXECUTE FUNCTION rockdev.protect_access_revision();

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT, INSERT, UPDATE ON rockdev.access_parkings, rockdev.access_parking_place_links,
      rockdev.sector_access_points, rockdev.approach_routes, rockdev.approach_route_legs,
      rockdev.subject_characteristics TO rockdev_api;
    GRANT SELECT, INSERT ON rockdev.characteristic_mutations, rockdev.access_mutations,
      rockdev.catalog_entity_bindings_v3 TO rockdev_api;
  END IF;
END $$;

COMMENT ON COLUMN rockdev.approach_routes.distance_metres IS
  'Authoritative geodesic length; <=500m is 3 stars, >500m through 2000m is 2 stars, and >2000m is 1 star.';
COMMENT ON COLUMN rockdev.subject_characteristics.status IS
  'STALE route observations remain reviewable but are excluded from normal reads and publication.';
