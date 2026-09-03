-- Detector v2 source releases bind one active Area geometry revision and add
-- an immutable physical ACCESS_WAYS artifact. Training snapshot v2 can include
-- human-created located v2 Boulders without photos or developed ancestors.

CREATE TYPE rockdev.detector_source_artifact_kind_v2 AS ENUM (
  'SOURCE_MANIFEST', 'LIDAR_COG', 'LAND_AOI', 'ACCESS_WAYS'
);
CREATE TYPE rockdev.manual_boulder_eligibility AS ENUM (
  'INCLUDED', 'UNLOCATED', 'OUTSIDE_COVERAGE', 'INVALID_ANCESTOR',
  'DETECTOR_ORIGIN_DEDUPLICATED'
);

CREATE UNIQUE INDEX rockdev_boulder_originating_candidate_unique
ON rockdev.boulders (originating_candidate_id)
WHERE originating_candidate_id IS NOT NULL;

CREATE TABLE rockdev.detector_area_bindings (
  id uuid PRIMARY KEY,
  area_place_id uuid NOT NULL REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  area_geometry_revision bigint NOT NULL CHECK (area_geometry_revision > 0),
  source_release_id uuid NOT NULL REFERENCES rockdev.geospatial_source_releases(id) ON DELETE RESTRICT,
  binding_sha256 text NOT NULL UNIQUE CHECK (binding_sha256 ~ '^[a-f0-9]{64}$'),
  bound_by uuid NOT NULL,
  bound_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (area_place_id, area_geometry_revision, source_release_id)
);

CREATE FUNCTION rockdev.validate_detector_area_binding()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM rockdev.development_place_containers AS area
    WHERE area.id = NEW.area_place_id
      AND area.kind = 'AREA'
      AND area.geometry_revision = NEW.area_geometry_revision
      AND area.lifecycle <> 'ARCHIVED'
      AND area.tombstoned_at IS NULL
  ) THEN
    RAISE EXCEPTION 'detector source must bind the current active Area geometry revision';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER rockdev_detector_area_binding_valid
BEFORE INSERT ON rockdev.detector_area_bindings
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_detector_area_binding();

REVOKE ALL ON FUNCTION rockdev.validate_detector_area_binding() FROM PUBLIC;

CREATE TABLE rockdev.detector_source_registrations_v2 (
  id uuid PRIMARY KEY,
  area_binding_id uuid NOT NULL UNIQUE REFERENCES rockdev.detector_area_bindings(id) ON DELETE RESTRICT,
  source_manifest_sha256 text NOT NULL CHECK (source_manifest_sha256 ~ '^[a-f0-9]{64}$'),
  registered_by uuid NOT NULL,
  registered_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  approved_at timestamptz,
  approval_evidence_sha256 text CHECK (approval_evidence_sha256 ~ '^[a-f0-9]{64}$'),
  CHECK ((approved_at IS NULL) = (approval_evidence_sha256 IS NULL))
);

CREATE TABLE rockdev.detector_source_artifacts_v2 (
  source_registration_id uuid NOT NULL
    REFERENCES rockdev.detector_source_registrations_v2(id) ON DELETE RESTRICT,
  kind rockdev.detector_source_artifact_kind_v2 NOT NULL,
  file_name text NOT NULL CHECK (file_name ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$'),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  byte_size bigint NOT NULL CHECK (byte_size > 0),
  object_key text NOT NULL UNIQUE CHECK (length(object_key) BETWEEN 1 AND 1000),
  metadata jsonb NOT NULL CHECK (jsonb_typeof(metadata) = 'object'),
  PRIMARY KEY (source_registration_id, kind),
  UNIQUE (source_registration_id, sha256)
);

CREATE TABLE rockdev.detector_access_way_evidence (
  source_registration_id uuid PRIMARY KEY
    REFERENCES rockdev.detector_source_registrations_v2(id) ON DELETE RESTRICT,
  artifact_sha256 text NOT NULL CHECK (artifact_sha256 ~ '^[a-f0-9]{64}$'),
  osm_snapshot_at timestamptz NOT NULL,
  coordinate_reference_system text NOT NULL CHECK (coordinate_reference_system = 'EPSG:3763'),
  included_highway_classes text[] NOT NULL,
  excluded_highway_classes text[] NOT NULL,
  way_count bigint NOT NULL CHECK (way_count >= 0),
  evidence_sha256 text NOT NULL UNIQUE CHECK (evidence_sha256 ~ '^[a-f0-9]{64}$'),
  CHECK ('motorway' = ANY(excluded_highway_classes)),
  CHECK ('motorway_link' = ANY(excluded_highway_classes)),
  CHECK ('construction' = ANY(excluded_highway_classes)),
  CHECK ('proposed' = ANY(excluded_highway_classes)),
  CHECK ('platform' = ANY(excluded_highway_classes))
);

CREATE TABLE rockdev.manual_boulder_feature_evidence (
  id uuid PRIMARY KEY,
  boulder_id uuid NOT NULL REFERENCES rockdev.boulders(id) ON DELETE RESTRICT,
  geometry_revision bigint NOT NULL CHECK (geometry_revision > 0),
  area_binding_id uuid NOT NULL REFERENCES rockdev.detector_area_bindings(id) ON DELETE RESTRICT,
  source_release_id uuid NOT NULL REFERENCES rockdev.geospatial_source_releases(id) ON DELETE RESTRICT,
  eligibility rockdev.manual_boulder_eligibility NOT NULL,
  extractor_image_digest text NOT NULL CHECK (extractor_image_digest ~ '^sha256:[a-f0-9]{64}$'),
  width smallint CHECK (width IS NULL OR width = 16),
  height smallint CHECK (height IS NULL OR height = 16),
  slope double precision[],
  roughness double precision[],
  local_relief double precision[],
  curvature double precision[],
  feature_sha256 text CHECK (feature_sha256 ~ '^[a-f0-9]{64}$'),
  spatial_block text CHECK (spatial_block ~ '^-?[0-9]+:-?[0-9]+$'),
  exclusion_evidence jsonb CHECK (exclusion_evidence IS NULL OR jsonb_typeof(exclusion_evidence) = 'object'),
  evidence_sha256 text NOT NULL UNIQUE CHECK (evidence_sha256 ~ '^[a-f0-9]{64}$'),
  extracted_at timestamptz NOT NULL,
  UNIQUE (boulder_id, geometry_revision, area_binding_id, source_release_id),
  CONSTRAINT rockdev_manual_boulder_feature_shape CHECK (
    (eligibility = 'INCLUDED' AND width = 16 AND height = 16
      AND rockdev.detector_channel_is_normalized(slope)
      AND rockdev.detector_channel_is_normalized(roughness)
      AND rockdev.detector_channel_is_normalized(local_relief)
      AND rockdev.detector_channel_is_normalized(curvature)
      AND feature_sha256 IS NOT NULL AND spatial_block IS NOT NULL
      AND exclusion_evidence IS NULL)
    OR (eligibility <> 'INCLUDED' AND width IS NULL AND height IS NULL
      AND slope IS NULL AND roughness IS NULL AND local_relief IS NULL AND curvature IS NULL
      AND feature_sha256 IS NULL AND spatial_block IS NULL AND exclusion_evidence IS NOT NULL)
  )
);

CREATE TABLE rockdev.detector_training_snapshots_v2 (
  id uuid PRIMARY KEY,
  mutation_id uuid NOT NULL,
  area_binding_id uuid NOT NULL REFERENCES rockdev.detector_area_bindings(id) ON DELETE RESTRICT,
  source_registration_id uuid NOT NULL
    REFERENCES rockdev.detector_source_registrations_v2(id) ON DELETE RESTRICT,
  cutoff_at timestamptz NOT NULL,
  candidate_label_count integer NOT NULL CHECK (candidate_label_count >= 0),
  included_manual_boulder_count integer NOT NULL CHECK (included_manual_boulder_count >= 0),
  excluded_manual_boulder_count integer NOT NULL CHECK (excluded_manual_boulder_count >= 0),
  positive_count integer NOT NULL CHECK (positive_count >= 0),
  negative_count integer NOT NULL CHECK (negative_count >= 0),
  spatial_block_size_metres integer NOT NULL CHECK (spatial_block_size_metres = 2000),
  split_algorithm text NOT NULL CHECK (split_algorithm = 'sha256-block-mod3-v1'),
  snapshot_sha256 text NOT NULL UNIQUE CHECK (snapshot_sha256 ~ '^[a-f0-9]{64}$'),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (created_by, mutation_id),
  CHECK (positive_count >= included_manual_boulder_count),
  CHECK (candidate_label_count + included_manual_boulder_count > 0)
);

CREATE TABLE rockdev.detector_training_snapshot_items_v2 (
  snapshot_id uuid NOT NULL REFERENCES rockdev.detector_training_snapshots_v2(id) ON DELETE RESTRICT,
  ordinal integer NOT NULL CHECK (ordinal >= 0),
  source_kind text NOT NULL CHECK (source_kind IN ('CANDIDATE_LABEL', 'MANUAL_BOULDER')),
  candidate_id uuid REFERENCES rockdev.detector_candidates(id) ON DELETE RESTRICT,
  resolved_label_id uuid REFERENCES rockdev.detector_resolved_labels(id) ON DELETE RESTRICT,
  manual_boulder_evidence_id uuid REFERENCES rockdev.manual_boulder_feature_evidence(id) ON DELETE RESTRICT,
  effective_label rockdev.detector_label_value NOT NULL CHECK (effective_label IN ('POSITIVE', 'NEGATIVE')),
  spatial_block text NOT NULL CHECK (spatial_block ~ '^-?[0-9]+:-?[0-9]+$'),
  partition rockdev.detector_snapshot_partition NOT NULL,
  feature_sha256 text NOT NULL CHECK (feature_sha256 ~ '^[a-f0-9]{64}$'),
  PRIMARY KEY (snapshot_id, ordinal),
  CONSTRAINT rockdev_detector_training_item_v2_shape CHECK (
    (source_kind = 'CANDIDATE_LABEL' AND candidate_id IS NOT NULL
      AND resolved_label_id IS NOT NULL AND manual_boulder_evidence_id IS NULL)
    OR (source_kind = 'MANUAL_BOULDER' AND candidate_id IS NULL
      AND resolved_label_id IS NULL AND manual_boulder_evidence_id IS NOT NULL
      AND effective_label = 'POSITIVE')
  )
);

CREATE TABLE rockdev.detector_training_staleness_events_v2 (
  id uuid PRIMARY KEY,
  snapshot_id uuid NOT NULL REFERENCES rockdev.detector_training_snapshots_v2(id) ON DELETE RESTRICT,
  reason text NOT NULL CHECK (reason IN (
    'BOULDER_RELOCATED', 'BOULDER_DELETED', 'ANCESTOR_ARCHIVED',
    'SOURCE_REVISION_CHANGED', 'AREA_REVISION_CHANGED'
  )),
  target_id uuid NOT NULL,
  evidence_sha256 text NOT NULL UNIQUE CHECK (evidence_sha256 ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

DO $immutable_triggers$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'detector_area_bindings', 'detector_source_registrations_v2',
    'detector_source_artifacts_v2', 'detector_access_way_evidence',
    'manual_boulder_feature_evidence', 'detector_training_snapshots_v2',
    'detector_training_snapshot_items_v2', 'detector_training_staleness_events_v2'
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
      rockdev.detector_area_bindings,
      rockdev.detector_source_registrations_v2,
      rockdev.detector_source_artifacts_v2,
      rockdev.detector_access_way_evidence,
      rockdev.manual_boulder_feature_evidence,
      rockdev.detector_training_snapshots_v2,
      rockdev.detector_training_snapshot_items_v2,
      rockdev.detector_training_staleness_events_v2
    TO rockdev_api;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_terrain_detector_worker') THEN
    GRANT SELECT ON TABLE
      rockdev.detector_area_bindings,
      rockdev.detector_source_registrations_v2,
      rockdev.detector_source_artifacts_v2,
      rockdev.detector_access_way_evidence,
      rockdev.manual_boulder_feature_evidence,
      rockdev.detector_training_snapshots_v2,
      rockdev.detector_training_snapshot_items_v2
    TO rockdev_terrain_detector_worker;
  END IF;
END;
$conditional_grants$;
