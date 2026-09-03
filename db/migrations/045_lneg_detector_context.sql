-- Reviewer-visible LNEG 1:1M shadow context. These tables are deliberately
-- one-way: they may reference frozen production inputs, while no generation,
-- activation, queue, suppression, place, or Catalog table references context
-- or experiment rows.

CREATE TYPE rockdev.lneg_context_feature_kind AS ENUM ('LITHOLOGY', 'FAULT');

CREATE TABLE rockdev.lneg_detector_context_sources (
  id uuid PRIMARY KEY,
  mutation_id uuid NOT NULL,
  source_metadata_url text NOT NULL CHECK (source_metadata_url ~ '^https://'),
  lithology_collection_id text NOT NULL CHECK (length(lithology_collection_id) BETWEEN 1 AND 255),
  lithology_collection_sha256 text NOT NULL CHECK (lithology_collection_sha256 ~ '^[a-f0-9]{64}$'),
  fault_collection_id text NOT NULL CHECK (length(fault_collection_id) BETWEEN 1 AND 255),
  fault_collection_sha256 text NOT NULL CHECK (fault_collection_sha256 ~ '^[a-f0-9]{64}$'),
  coordinate_reference_system text NOT NULL CHECK (coordinate_reference_system = 'EPSG:3763'),
  scale_denominator integer NOT NULL CHECK (scale_denominator = 1000000),
  usage_class text NOT NULL CHECK (usage_class = 'NON_COMMERCIAL'),
  expected_feature_batch_sha256 text NOT NULL
    CHECK (expected_feature_batch_sha256 ~ '^[a-f0-9]{64}$'),
  source_review_sha256 text NOT NULL UNIQUE CHECK (source_review_sha256 ~ '^[a-f0-9]{64}$'),
  registered_by uuid NOT NULL,
  registered_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (registered_by, mutation_id)
);

CREATE TABLE rockdev.lneg_context_feature_batches (
  id uuid PRIMARY KEY,
  context_source_id uuid NOT NULL REFERENCES rockdev.lneg_detector_context_sources(id) ON DELETE RESTRICT,
  feature_count integer NOT NULL CHECK (feature_count BETWEEN 1 AND 100000),
  page_count integer NOT NULL CHECK (page_count BETWEEN 1 AND 100),
  response_bytes bigint NOT NULL CHECK (response_bytes BETWEEN 1 AND 268435456),
  feature_batch_sha256 text NOT NULL UNIQUE CHECK (feature_batch_sha256 ~ '^[a-f0-9]{64}$'),
  acquired_at timestamptz NOT NULL,
  tool_image_digest text NOT NULL CHECK (tool_image_digest ~ '^sha256:[a-f0-9]{64}$')
);

CREATE TABLE rockdev.lneg_context_features (
  batch_id uuid NOT NULL REFERENCES rockdev.lneg_context_feature_batches(id) ON DELETE RESTRICT,
  ordinal integer NOT NULL CHECK (ordinal BETWEEN 0 AND 99999),
  provider_feature_id text NOT NULL CHECK (length(provider_feature_id) BETWEEN 1 AND 255),
  feature_kind rockdev.lneg_context_feature_kind NOT NULL,
  geometry geometry(Geometry, 3763) NOT NULL,
  lithology text,
  geological_system text,
  source_properties_sha256 text NOT NULL CHECK (source_properties_sha256 ~ '^[a-f0-9]{64}$'),
  feature_sha256 text NOT NULL CHECK (feature_sha256 ~ '^[a-f0-9]{64}$'),
  PRIMARY KEY (batch_id, ordinal),
  UNIQUE (batch_id, provider_feature_id),
  CHECK (ST_IsValid(geometry) AND NOT ST_IsEmpty(geometry)),
  CHECK (
    (feature_kind = 'LITHOLOGY' AND GeometryType(geometry) IN ('POLYGON', 'MULTIPOLYGON')
      AND lithology IS NOT NULL AND geological_system IS NOT NULL)
    OR (feature_kind = 'FAULT' AND GeometryType(geometry) IN ('LINESTRING', 'MULTILINESTRING')
      AND lithology IS NULL AND geological_system IS NULL)
  )
);
CREATE INDEX rockdev_lneg_context_features_geometry_idx
ON rockdev.lneg_context_features USING gist (geometry);

CREATE TABLE rockdev.lneg_context_derivation_batches (
  id uuid PRIMARY KEY,
  mutation_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  context_source_id uuid NOT NULL REFERENCES rockdev.lneg_detector_context_sources(id) ON DELETE RESTRICT,
  feature_batch_id uuid NOT NULL REFERENCES rockdev.lneg_context_feature_batches(id) ON DELETE RESTRICT,
  candidate_count integer NOT NULL CHECK (candidate_count BETWEEN 0 AND 10000),
  candidate_context_sha256 text NOT NULL UNIQUE CHECK (candidate_context_sha256 ~ '^[a-f0-9]{64}$'),
  derived_by uuid NOT NULL,
  derived_at timestamptz NOT NULL,
  UNIQUE (derived_by, mutation_id)
);

CREATE TABLE rockdev.lneg_candidate_context (
  id uuid PRIMARY KEY,
  candidate_id uuid NOT NULL REFERENCES rockdev.detector_candidates_v4(id) ON DELETE RESTRICT,
  context_source_id uuid NOT NULL REFERENCES rockdev.lneg_detector_context_sources(id) ON DELETE RESTRICT,
  feature_batch_id uuid NOT NULL REFERENCES rockdev.lneg_context_feature_batches(id) ON DELETE RESTRICT,
  derivation_batch_id uuid NOT NULL
    REFERENCES rockdev.lneg_context_derivation_batches(id) ON DELETE RESTRICT,
  lithology text,
  geological_system text,
  provenance_feature_id text,
  ambiguous boolean NOT NULL,
  missing boolean NOT NULL,
  contact_distance_band text NOT NULL CHECK (contact_distance_band IN (
    'ON', 'LT_25M', 'LT_100M', 'LT_500M', 'GE_500M', 'MISSING'
  )),
  fault_distance_band text NOT NULL CHECK (fault_distance_band IN (
    'ON', 'LT_25M', 'LT_100M', 'LT_500M', 'GE_500M', 'MISSING'
  )),
  overlap_resolution text NOT NULL CHECK (
    overlap_resolution = 'SMALLEST_POLYGON_AREA_THEN_LEXICAL_FEATURE_ID'
  ),
  context_feature_sha256 text NOT NULL UNIQUE CHECK (context_feature_sha256 ~ '^[a-f0-9]{64}$'),
  derived_at timestamptz NOT NULL,
  UNIQUE (candidate_id, context_source_id),
  CHECK (
    (missing AND lithology IS NULL AND geological_system IS NULL AND provenance_feature_id IS NULL
      AND contact_distance_band = 'MISSING')
    OR (NOT missing AND lithology IS NOT NULL AND geological_system IS NOT NULL
      AND provenance_feature_id IS NOT NULL)
  )
);

CREATE TABLE rockdev.lneg_shadow_experiments (
  id uuid PRIMARY KEY,
  training_snapshot_id uuid NOT NULL REFERENCES rockdev.detector_training_snapshots_v2(id) ON DELETE RESTRICT,
  training_snapshot_sha256 text NOT NULL CHECK (training_snapshot_sha256 ~ '^[a-f0-9]{64}$'),
  generation_profile_id uuid NOT NULL REFERENCES rockdev.detector_generation_profiles(id) ON DELETE RESTRICT,
  generation_profile_digest text NOT NULL CHECK (generation_profile_digest ~ '^[a-f0-9]{64}$'),
  candidate_channels_sha256 text NOT NULL CHECK (candidate_channels_sha256 ~ '^[a-f0-9]{64}$'),
  context_source_id uuid NOT NULL REFERENCES rockdev.lneg_detector_context_sources(id) ON DELETE RESTRICT,
  context_feature_batch_id uuid NOT NULL REFERENCES rockdev.lneg_context_feature_batches(id) ON DELETE RESTRICT,
  context_feature_batch_sha256 text NOT NULL CHECK (context_feature_batch_sha256 ~ '^[a-f0-9]{64}$'),
  algorithm text NOT NULL CHECK (algorithm = 'L2_LOGISTIC_REGRESSION'),
  implementation_digest text NOT NULL CHECK (implementation_digest ~ '^[a-f0-9]{64}$'),
  regularization double precision NOT NULL CHECK (regularization > 0),
  deterministic_seed bigint NOT NULL CHECK (deterministic_seed >= 0),
  input_schema jsonb NOT NULL CHECK (jsonb_typeof(input_schema) = 'object'),
  model jsonb NOT NULL CHECK (jsonb_typeof(model) = 'object'),
  model_sha256 text NOT NULL UNIQUE CHECK (model_sha256 ~ '^[a-f0-9]{64}$'),
  publication_sha256 text NOT NULL UNIQUE CHECK (publication_sha256 ~ '^[a-f0-9]{64}$'),
  baseline_metrics jsonb NOT NULL CHECK (jsonb_typeof(baseline_metrics) = 'object'),
  experimental_metrics jsonb NOT NULL CHECK (jsonb_typeof(experimental_metrics) = 'object'),
  metric_deltas jsonb NOT NULL CHECK (jsonb_typeof(metric_deltas) = 'object'),
  warnings text[] NOT NULL CHECK (
    warnings <@ ARRAY['AVERAGE_PRECISION_REGRESSION','BRIER_SCORE_REGRESSION']::text[]
  ),
  production_influence boolean NOT NULL CHECK (production_influence = false),
  reviewer_label text NOT NULL CHECK (
    reviewer_label = 'Experimental · 1:1,000,000 · not used for site creation.'
  ),
  published_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE rockdev.lneg_experimental_candidate_scores (
  experiment_id uuid NOT NULL REFERENCES rockdev.lneg_shadow_experiments(id) ON DELETE RESTRICT,
  candidate_id uuid NOT NULL REFERENCES rockdev.detector_candidates_v4(id) ON DELETE RESTRICT,
  baseline_score double precision NOT NULL CHECK (baseline_score BETWEEN 0 AND 1),
  experimental_geology_score double precision NOT NULL CHECK (experimental_geology_score BETWEEN 0 AND 1),
  score_features_sha256 text NOT NULL CHECK (score_features_sha256 ~ '^[a-f0-9]{64}$'),
  PRIMARY KEY (experiment_id, candidate_id)
);

CREATE TABLE rockdev.lneg_experiment_exposure_audit (
  id uuid PRIMARY KEY,
  experiment_id uuid NOT NULL REFERENCES rockdev.lneg_shadow_experiments(id) ON DELETE RESTRICT,
  candidate_id uuid NOT NULL REFERENCES rockdev.detector_candidates_v4(id) ON DELETE RESTRICT,
  reviewer_user_id uuid NOT NULL,
  review_id uuid REFERENCES rockdev.detector_candidate_reviews_v4(id) ON DELETE RESTRICT,
  exposed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (experiment_id, candidate_id, reviewer_user_id, exposed_at)
);
CREATE UNIQUE INDEX rockdev_lneg_exposure_review_unique
ON rockdev.lneg_experiment_exposure_audit (review_id)
WHERE review_id IS NOT NULL;

CREATE TABLE rockdev.lneg_experiment_outbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id uuid NOT NULL UNIQUE,
  experiment_id uuid NOT NULL REFERENCES rockdev.lneg_shadow_experiments(id) ON DELETE RESTRICT,
  event_kind text NOT NULL CHECK (event_kind IN (
    'lneg.experiment.published', 'lneg.experiment.exposed'
  )),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

DO $immutable_triggers$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'lneg_detector_context_sources', 'lneg_context_feature_batches',
    'lneg_context_features', 'lneg_context_derivation_batches',
    'lneg_candidate_context', 'lneg_shadow_experiments',
    'lneg_experimental_candidate_scores', 'lneg_experiment_exposure_audit',
    'lneg_experiment_outbox'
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
      rockdev.lneg_detector_context_sources,
      rockdev.lneg_context_feature_batches,
      rockdev.lneg_context_features,
      rockdev.lneg_context_derivation_batches,
      rockdev.lneg_candidate_context,
      rockdev.lneg_shadow_experiments,
      rockdev.lneg_experimental_candidate_scores,
      rockdev.lneg_experiment_exposure_audit,
      rockdev.lneg_experiment_outbox
    TO rockdev_api;
    GRANT USAGE, SELECT ON SEQUENCE rockdev.lneg_experiment_outbox_id_seq TO rockdev_api;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_terrain_detector_worker') THEN
    GRANT SELECT ON TABLE
      rockdev.lneg_detector_context_sources,
      rockdev.lneg_context_feature_batches,
      rockdev.lneg_context_features,
      rockdev.lneg_context_derivation_batches,
      rockdev.lneg_candidate_context,
      rockdev.detector_candidates_v4,
      rockdev.detector_training_snapshots_v2,
      rockdev.detector_generation_profiles
    TO rockdev_terrain_detector_worker;
    GRANT INSERT ON TABLE
      rockdev.lneg_context_derivation_batches,
      rockdev.lneg_candidate_context,
      rockdev.lneg_shadow_experiments,
      rockdev.lneg_experimental_candidate_scores
    TO rockdev_terrain_detector_worker;
  END IF;
END;
$conditional_grants$;
