-- Immutable RockDev geospatial-source and terrain-detector provenance. Source
-- artifacts are acquired and modelled outside production; this boundary admits
-- only strict, content-addressed run manifests. Canonical Catalog state remains
-- outside RockDev.

CREATE TYPE rockdev.detector_run_mode AS ENUM ('SHADOW', 'AUTO_CREATE');
CREATE TYPE rockdev.detector_candidate_kind AS ENUM (
  'BOULDER_CLUSTER', 'CLIFF_OUTCROP', 'TALUS'
);
CREATE TYPE rockdev.detector_candidate_decision AS ENUM (
  'SHADOWED',
  'SUPPRESSED_BUSTED',
  'SUPPRESSED_EXISTING',
  'SUPPRESSED_NEAR_CANDIDATE',
  'PROMOTED'
);

CREATE TABLE rockdev.geospatial_source_releases (
  id uuid PRIMARY KEY,
  region_id text NOT NULL CHECK (region_id ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$'),
  provider text NOT NULL CHECK (length(btrim(provider)) BETWEEN 1 AND 120),
  dataset text NOT NULL CHECK (length(btrim(dataset)) BETWEEN 1 AND 240),
  manifest_sha256 text NOT NULL UNIQUE CHECK (manifest_sha256 ~ '^[a-f0-9]{64}$'),
  first_observed_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE rockdev.detector_models (
  version text PRIMARY KEY CHECK (version ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$'),
  model_sha256 text NOT NULL UNIQUE CHECK (model_sha256 ~ '^[a-f0-9]{64}$'),
  label_set_sha256 text NOT NULL CHECK (label_set_sha256 ~ '^[a-f0-9]{64}$'),
  first_observed_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE rockdev.detector_runs (
  id uuid PRIMARY KEY,
  mode rockdev.detector_run_mode NOT NULL,
  region_id text NOT NULL CHECK (region_id ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$'),
  source_release_id uuid NOT NULL
    REFERENCES rockdev.geospatial_source_releases(id) ON DELETE RESTRICT,
  map_catalog_version text NOT NULL
    CHECK (map_catalog_version ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$'),
  model_version text NOT NULL REFERENCES rockdev.detector_models(version) ON DELETE RESTRICT,
  validation_sample_size integer NOT NULL CHECK (validation_sample_size >= 0),
  validation_true_positives integer NOT NULL CHECK (
    validation_true_positives >= 0 AND validation_true_positives <= validation_sample_size
  ),
  validation_precision double precision NOT NULL CHECK (
    validation_precision >= 0 AND validation_precision <= 1
  ),
  heuristic_threshold double precision NOT NULL CHECK (
    heuristic_threshold >= 0 AND heuristic_threshold <= 1
  ),
  model_threshold double precision NOT NULL CHECK (
    model_threshold >= 0 AND model_threshold <= 1
  ),
  ensemble_threshold double precision NOT NULL CHECK (
    ensemble_threshold >= 0 AND ensemble_threshold <= 1
  ),
  manifest_sha256 text NOT NULL UNIQUE CHECK (manifest_sha256 ~ '^[a-f0-9]{64}$'),
  generated_at timestamptz NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (
    (validation_sample_size = 0 AND validation_true_positives = 0 AND validation_precision = 0)
    OR (
      validation_sample_size > 0
      AND abs(
        validation_precision -
        validation_true_positives::double precision / validation_sample_size::double precision
      ) <= 0.000000000001
    )
  ),
  CHECK (
    mode = 'SHADOW'
    OR (validation_sample_size >= 100 AND validation_precision >= 0.75)
  )
);

CREATE INDEX rockdev_detector_runs_release_idx
ON rockdev.detector_runs (region_id, source_release_id, model_version, generated_at DESC);

CREATE TABLE rockdev.detector_activations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shadow_run_id uuid NOT NULL UNIQUE REFERENCES rockdev.detector_runs(id) ON DELETE RESTRICT,
  region_id text NOT NULL CHECK (region_id ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$'),
  source_release_id uuid NOT NULL
    REFERENCES rockdev.geospatial_source_releases(id) ON DELETE RESTRICT,
  map_catalog_version text NOT NULL
    CHECK (map_catalog_version ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$'),
  model_version text NOT NULL REFERENCES rockdev.detector_models(version) ON DELETE RESTRICT,
  activated_by uuid NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 2000),
  activated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (region_id, source_release_id, map_catalog_version, model_version)
);

CREATE TABLE rockdev.detector_candidates (
  id uuid PRIMARY KEY,
  run_id uuid NOT NULL REFERENCES rockdev.detector_runs(id) ON DELETE RESTRICT,
  location geometry(Point, 4326) NOT NULL,
  footprint geometry(Polygon, 4326) NOT NULL,
  candidate_kind rockdev.detector_candidate_kind NOT NULL,
  heuristic_score double precision NOT NULL CHECK (heuristic_score >= 0 AND heuristic_score <= 1),
  model_score double precision NOT NULL CHECK (model_score >= 0 AND model_score <= 1),
  ensemble_score double precision NOT NULL CHECK (ensemble_score >= 0 AND ensemble_score <= 1),
  reason_codes text[] NOT NULL CHECK (
    cardinality(reason_codes) BETWEEN 1 AND 32
    AND array_position(reason_codes, NULL) IS NULL
  ),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (NOT ST_IsEmpty(location)),
  CHECK (NOT ST_IsEmpty(footprint) AND ST_IsValid(footprint)),
  UNIQUE (run_id, id)
);

CREATE INDEX rockdev_detector_candidates_location_idx
ON rockdev.detector_candidates USING gist (location);
CREATE INDEX rockdev_detector_candidates_run_score_idx
ON rockdev.detector_candidates (run_id, ensemble_score DESC, id);

CREATE TABLE rockdev.detector_candidate_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  candidate_id uuid NOT NULL UNIQUE
    REFERENCES rockdev.detector_candidates(id) ON DELETE RESTRICT,
  decision rockdev.detector_candidate_decision NOT NULL,
  site_id uuid REFERENCES rockdev.development_sites(id) ON DELETE RESTRICT,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(detail) = 'object'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((decision = 'PROMOTED') = (site_id IS NOT NULL))
);

CREATE INDEX rockdev_detector_candidate_events_site_idx
ON rockdev.detector_candidate_events (site_id)
WHERE site_id IS NOT NULL;

DO $immutable_triggers$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'geospatial_source_releases',
    'detector_models',
    'detector_runs',
    'detector_activations',
    'detector_candidates',
    'detector_candidate_events'
  ]
  LOOP
    EXECUTE format(
      'CREATE TRIGGER rockdev_%s_immutable BEFORE UPDATE OR DELETE ON rockdev.%I '
      || 'FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change()',
      table_name,
      table_name
    );
    EXECUTE format(
      'CREATE TRIGGER rockdev_%s_reject_truncate BEFORE TRUNCATE ON rockdev.%I '
      || 'FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change()',
      table_name,
      table_name
    );
  END LOOP;
END;
$immutable_triggers$;

DO $grant_detector_api$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_api') THEN
    GRANT SELECT, INSERT ON TABLE
      rockdev.geospatial_source_releases,
      rockdev.detector_models,
      rockdev.detector_runs,
      rockdev.detector_activations,
      rockdev.detector_candidates,
      rockdev.detector_candidate_events
    TO rockdev_api;
    GRANT USAGE, SELECT ON SEQUENCE
      rockdev.detector_candidate_events_id_seq
    TO rockdev_api;
  END IF;
END;
$grant_detector_api$;
