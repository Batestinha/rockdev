-- Immutable, schema-bound CLIFF_TOE_APRON_V1 generation profiles and v4 jobs.
-- Profile activation never mutates queued/running work; each job freezes the
-- profile, source artifacts, algorithm, and independently eligible CNN model.

CREATE TYPE rockdev.detector_candidate_kind_v4 AS ENUM ('CLIFF_TOE');
CREATE TYPE rockdev.detector_v4_job_state AS ENUM (
  'QUEUED', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED'
);

CREATE TABLE rockdev.detector_generation_profiles (
  id uuid PRIMARY KEY,
  mutation_id uuid NOT NULL,
  base_profile_id uuid REFERENCES rockdev.detector_generation_profiles(id) ON DELETE RESTRICT,
  area_binding_id uuid NOT NULL REFERENCES rockdev.detector_area_bindings(id) ON DELETE RESTRICT,
  source_registration_id uuid NOT NULL REFERENCES rockdev.detector_source_registrations_v2(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  algorithm text NOT NULL CHECK (algorithm = 'CLIFF_TOE_APRON_V1'),
  configuration jsonb NOT NULL CHECK (jsonb_typeof(configuration) = 'object'),
  configuration_sha256 text NOT NULL CHECK (configuration_sha256 ~ '^[a-f0-9]{64}$'),
  change_reason text NOT NULL CHECK (length(btrim(change_reason)) BETWEEN 1 AND 2000),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (created_by, mutation_id),
  UNIQUE (area_binding_id, name, configuration_sha256)
);

CREATE FUNCTION rockdev.detector_generation_configuration_valid(configuration jsonb)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
STRICT
AS $$
DECLARE
  weights_total numeric;
BEGIN
  IF jsonb_typeof(configuration) <> 'object'
     OR jsonb_object_length(configuration) <> 11
     OR NOT configuration ?& ARRAY[
       'algorithm', 'analysisResolutionMetres', 'minimumCandidateSeparationMetres',
       'maximumCandidates', 'sourceFace', 'descent', 'landing', 'access',
       'weights', 'acceptanceScore', 'reasonThresholds'
     ]
     OR jsonb_typeof(configuration->'sourceFace') <> 'object'
     OR jsonb_object_length(configuration->'sourceFace') <> 6
     OR NOT (configuration->'sourceFace') ?& ARRAY[
       'minimumSlopeDegrees', 'minimumAbsoluteCurvaturePerMetre',
       'minimumConnectedAreaSquareMetres', 'seedSpacingMetres',
       'slopeSaturationDegrees', 'curvatureSaturationPerMetre'
     ]
     OR jsonb_typeof(configuration->'descent') <> 'object'
     OR jsonb_object_length(configuration->'descent') <> 5
     OR NOT (configuration->'descent') ?& ARRAY[
       'minimumTraceMetres', 'maximumTraceMetres', 'minimumVerticalDropMetres',
       'corridorHalfWidthMetres', 'dropSaturationMetres'
     ]
     OR jsonb_typeof(configuration->'landing') <> 'object'
     OR jsonb_object_length(configuration->'landing') <> 8
     OR NOT (configuration->'landing') ?& ARRAY[
       'maximumMeanSlopeDegrees', 'minimumRoughnessMetres', 'minimumLocalReliefMetres',
       'patchRadiusMetres', 'minimumQualifyingFraction', 'slopeSaturationDegrees',
       'roughnessSaturationMetres', 'reliefSaturationMetres'
     ]
     OR jsonb_typeof(configuration->'access') <> 'object'
     OR jsonb_object_length(configuration->'access') <> 3
     OR NOT (configuration->'access') ?& ARRAY[
       'fullScoreThroughMetres', 'zeroScoreAtMetres', 'hardMaximumMetres'
     ]
     OR jsonb_typeof(configuration->'weights') <> 'object'
     OR jsonb_typeof(configuration->'reasonThresholds') <> 'object'
     OR jsonb_object_length(configuration->'reasonThresholds') <> 3
     OR NOT (configuration->'reasonThresholds') ?& ARRAY[
       'strongSourceFace', 'strongLanding', 'accessible'
     ]
     OR configuration->>'algorithm' <> 'CLIFF_TOE_APRON_V1'
     OR (configuration->>'analysisResolutionMetres')::numeric NOT BETWEEN 1 AND 8
     OR (configuration->>'minimumCandidateSeparationMetres')::numeric NOT BETWEEN 4 AND 100
     OR (configuration->>'maximumCandidates')::integer NOT BETWEEN 1 AND 10000
     OR (configuration#>>'{sourceFace,minimumSlopeDegrees}')::numeric NOT BETWEEN 15 AND 75
     OR (configuration#>>'{sourceFace,minimumAbsoluteCurvaturePerMetre}')::numeric NOT BETWEEN 0 AND 5
     OR (configuration#>>'{sourceFace,minimumConnectedAreaSquareMetres}')::numeric NOT BETWEEN 4 AND 10000
     OR (configuration#>>'{sourceFace,seedSpacingMetres}')::numeric NOT BETWEEN 4 AND 100
     OR (configuration#>>'{sourceFace,slopeSaturationDegrees}')::numeric NOT BETWEEN 15 AND 90
     OR (configuration#>>'{sourceFace,curvatureSaturationPerMetre}')::numeric NOT BETWEEN 0.01 AND 10
     OR (configuration#>>'{descent,minimumTraceMetres}')::numeric NOT BETWEEN 0 AND 500
     OR (configuration#>>'{descent,maximumTraceMetres}')::numeric NOT BETWEEN 0 AND 500
     OR (configuration#>>'{descent,maximumTraceMetres}')::numeric
       <= (configuration#>>'{descent,minimumTraceMetres}')::numeric
     OR (configuration#>>'{descent,minimumVerticalDropMetres}')::numeric NOT BETWEEN 0 AND 100
     OR (configuration#>>'{descent,corridorHalfWidthMetres}')::numeric NOT BETWEEN 2 AND 50
     OR (configuration#>>'{descent,dropSaturationMetres}')::numeric NOT BETWEEN 0.01 AND 200
     OR (configuration#>>'{landing,maximumMeanSlopeDegrees}')::numeric NOT BETWEEN 0 AND 45
     OR (configuration#>>'{landing,minimumRoughnessMetres}')::numeric NOT BETWEEN 0 AND 5
     OR (configuration#>>'{landing,minimumLocalReliefMetres}')::numeric NOT BETWEEN 0 AND 20
     OR (configuration#>>'{landing,patchRadiusMetres}')::numeric NOT BETWEEN 2 AND 32
     OR (configuration#>>'{landing,minimumQualifyingFraction}')::numeric NOT BETWEEN 0.1 AND 1
     OR (configuration#>>'{landing,slopeSaturationDegrees}')::numeric NOT BETWEEN 0 AND 45
     OR (configuration#>>'{landing,roughnessSaturationMetres}')::numeric NOT BETWEEN 0.01 AND 10
     OR (configuration#>>'{landing,reliefSaturationMetres}')::numeric NOT BETWEEN 0.01 AND 40
     OR (configuration#>>'{access,fullScoreThroughMetres}')::numeric NOT BETWEEN 0 AND 20000
     OR (configuration#>>'{access,zeroScoreAtMetres}')::numeric NOT BETWEEN 0 AND 20000
     OR (configuration#>>'{access,zeroScoreAtMetres}')::numeric
       <= (configuration#>>'{access,fullScoreThroughMetres}')::numeric
     OR (configuration#>>'{reasonThresholds,strongSourceFace}')::numeric NOT BETWEEN 0 AND 1
     OR (configuration#>>'{reasonThresholds,strongLanding}')::numeric NOT BETWEEN 0 AND 1
     OR (configuration#>>'{reasonThresholds,accessible}')::numeric NOT BETWEEN 0 AND 1
     OR (configuration->>'acceptanceScore')::numeric NOT BETWEEN 0 AND 1 THEN
    RETURN false;
  END IF;
  IF configuration#>'{access,hardMaximumMetres}' <> 'null'::jsonb
     AND ((configuration#>>'{access,hardMaximumMetres}')::numeric NOT BETWEEN 0 AND 50000
       OR (configuration#>>'{access,hardMaximumMetres}')::numeric
         <= (configuration#>>'{access,zeroScoreAtMetres}')::numeric) THEN
    RETURN false;
  END IF;
  SELECT sum(value::numeric) INTO weights_total
  FROM jsonb_each_text(configuration->'weights');
  RETURN weights_total = 100
    AND jsonb_object_length(configuration->'weights') = 7;
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END;
$$;
ALTER TABLE rockdev.detector_generation_profiles
ADD CONSTRAINT rockdev_detector_generation_configuration_valid
CHECK (rockdev.detector_generation_configuration_valid(configuration));

CREATE TABLE rockdev.detector_generation_shadow_comparisons (
  id uuid PRIMARY KEY,
  profile_id uuid NOT NULL REFERENCES rockdev.detector_generation_profiles(id) ON DELETE RESTRICT,
  active_profile_id uuid REFERENCES rockdev.detector_generation_profiles(id) ON DELETE RESTRICT,
  shadow_run_id uuid NOT NULL UNIQUE,
  candidate_count integer NOT NULL CHECK (candidate_count BETWEEN 0 AND 10000),
  active_candidate_count integer NOT NULL CHECK (active_candidate_count BETWEEN 0 AND 10000),
  overlap_count integer NOT NULL CHECK (
    overlap_count >= 0 AND overlap_count <= candidate_count AND overlap_count <= active_candidate_count
  ),
  component_distributions jsonb NOT NULL CHECK (jsonb_typeof(component_distributions) = 'object'),
  manual_positive_coverage double precision NOT NULL CHECK (manual_positive_coverage BETWEEN 0 AND 1),
  holdout_metrics jsonb NOT NULL CHECK (jsonb_typeof(holdout_metrics) = 'object'),
  map_differences jsonb NOT NULL CHECK (jsonb_typeof(map_differences) = 'object'),
  comparison_sha256 text NOT NULL UNIQUE CHECK (comparison_sha256 ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE rockdev.detector_generation_activations (
  id uuid PRIMARY KEY,
  mutation_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  area_binding_id uuid NOT NULL REFERENCES rockdev.detector_area_bindings(id) ON DELETE RESTRICT,
  profile_id uuid NOT NULL REFERENCES rockdev.detector_generation_profiles(id) ON DELETE RESTRICT,
  profile_digest text NOT NULL CHECK (profile_digest ~ '^[a-f0-9]{64}$'),
  previous_profile_id uuid REFERENCES rockdev.detector_generation_profiles(id) ON DELETE RESTRICT,
  activation_revision bigint NOT NULL CHECK (activation_revision > 0),
  shadow_comparison_id uuid REFERENCES rockdev.detector_generation_shadow_comparisons(id) ON DELETE RESTRICT,
  acknowledged_no_shadow_comparison boolean NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 2000),
  activated_by uuid NOT NULL,
  activated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (activated_by, mutation_id),
  UNIQUE (area_binding_id, activation_revision),
  CHECK ((shadow_comparison_id IS NULL) = acknowledged_no_shadow_comparison)
);
CREATE INDEX rockdev_detector_generation_active_idx
ON rockdev.detector_generation_activations (area_binding_id, activation_revision DESC);

CREATE TABLE rockdev.detector_jobs_v4 (
  id uuid PRIMARY KEY,
  mutation_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  mode rockdev.detector_run_mode NOT NULL,
  area_binding_id uuid NOT NULL REFERENCES rockdev.detector_area_bindings(id) ON DELETE RESTRICT,
  source_registration_id uuid NOT NULL REFERENCES rockdev.detector_source_registrations_v2(id) ON DELETE RESTRICT,
  profile_id uuid NOT NULL REFERENCES rockdev.detector_generation_profiles(id) ON DELETE RESTRICT,
  profile_digest text NOT NULL CHECK (profile_digest ~ '^[a-f0-9]{64}$'),
  source_artifact_digests jsonb NOT NULL CHECK (jsonb_typeof(source_artifact_digests) = 'object'),
  algorithm text NOT NULL CHECK (algorithm = 'CLIFF_TOE_APRON_V1'),
  model_version text REFERENCES rockdev.detector_models(version) ON DELETE RESTRICT,
  model_sha256 text CHECK (model_sha256 ~ '^[a-f0-9]{64}$'),
  job jsonb NOT NULL CHECK (jsonb_typeof(job) = 'object'),
  job_sha256 text NOT NULL UNIQUE CHECK (job_sha256 ~ '^[a-f0-9]{64}$'),
  queued_by uuid NOT NULL,
  queued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (queued_by, mutation_id),
  CHECK ((model_version IS NULL) = (model_sha256 IS NULL)),
  CHECK (mode = 'SHADOW' OR model_version IS NOT NULL)
);

CREATE TABLE rockdev.detector_job_status_events_v4 (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id uuid NOT NULL UNIQUE,
  job_id uuid NOT NULL REFERENCES rockdev.detector_jobs_v4(id) ON DELETE RESTRICT,
  state rockdev.detector_v4_job_state NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(detail) = 'object'),
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX rockdev_detector_job_status_v4_idx
ON rockdev.detector_job_status_events_v4 (job_id, occurred_at DESC, id DESC);

CREATE TABLE rockdev.detector_runs_v4 (
  id uuid PRIMARY KEY,
  job_id uuid NOT NULL UNIQUE REFERENCES rockdev.detector_jobs_v4(id) ON DELETE RESTRICT,
  profile_id uuid NOT NULL REFERENCES rockdev.detector_generation_profiles(id) ON DELETE RESTRICT,
  profile_digest text NOT NULL CHECK (profile_digest ~ '^[a-f0-9]{64}$'),
  algorithm text NOT NULL CHECK (algorithm = 'CLIFF_TOE_APRON_V1'),
  candidate_count integer NOT NULL CHECK (candidate_count BETWEEN 0 AND 10000),
  candidates_sha256 text NOT NULL CHECK (candidates_sha256 ~ '^[a-f0-9]{64}$'),
  receipt jsonb NOT NULL CHECK (jsonb_typeof(receipt) = 'object'),
  receipt_sha256 text NOT NULL UNIQUE CHECK (receipt_sha256 ~ '^[a-f0-9]{64}$'),
  generated_at timestamptz NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE rockdev.detector_candidates_v4 (
  id uuid PRIMARY KEY,
  run_id uuid NOT NULL REFERENCES rockdev.detector_runs_v4(id) ON DELETE RESTRICT,
  candidate_kind rockdev.detector_candidate_kind_v4 NOT NULL,
  location geometry(Point, 4326) NOT NULL,
  footprint geometry(Polygon, 4326) NOT NULL,
  profile_id uuid NOT NULL REFERENCES rockdev.detector_generation_profiles(id) ON DELETE RESTRICT,
  profile_digest text NOT NULL CHECK (profile_digest ~ '^[a-f0-9]{64}$'),
  component_scores jsonb NOT NULL CHECK (jsonb_typeof(component_scores) = 'object'),
  weighted_score double precision NOT NULL CHECK (weighted_score BETWEEN 0 AND 1),
  source_cliff_evidence jsonb NOT NULL CHECK (jsonb_typeof(source_cliff_evidence) = 'object'),
  descent_trace_summary jsonb NOT NULL CHECK (jsonb_typeof(descent_trace_summary) = 'object'),
  descent_trace_sha256 text NOT NULL CHECK (descent_trace_sha256 ~ '^[a-f0-9]{64}$'),
  landing_evidence jsonb NOT NULL CHECK (jsonb_typeof(landing_evidence) = 'object'),
  nearest_way_id bigint,
  nearest_way_class text,
  nearest_way_access text CHECK (nearest_way_access IN (
    'ALLOWED', 'DESIGNATED', 'PERMISSIVE', 'UNKNOWN', 'PRIVATE', 'PROHIBITED'
  )),
  nearest_way_distance_metres double precision CHECK (
    nearest_way_distance_metres BETWEEN 0 AND 50000
  ),
  reason_codes text[] NOT NULL CHECK (cardinality(reason_codes) BETWEEN 0 AND 32),
  candidate_evidence_sha256 text NOT NULL UNIQUE CHECK (candidate_evidence_sha256 ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (run_id, id),
  CHECK (ST_IsValid(footprint) AND NOT ST_IsEmpty(footprint) AND NOT ST_IsEmpty(location)),
  CHECK ((nearest_way_id IS NULL AND nearest_way_class IS NULL AND nearest_way_access IS NULL
      AND nearest_way_distance_metres IS NULL)
    OR (nearest_way_id IS NOT NULL AND nearest_way_class IS NOT NULL
      AND nearest_way_access IS NOT NULL AND nearest_way_distance_metres IS NOT NULL))
);
CREATE INDEX rockdev_detector_candidates_v4_location_idx
ON rockdev.detector_candidates_v4 USING gist (location);
CREATE INDEX rockdev_detector_candidates_v4_score_idx
ON rockdev.detector_candidates_v4 (run_id, weighted_score DESC, id);

CREATE TABLE rockdev.detector_candidate_generation_evidence (
  candidate_id uuid PRIMARY KEY REFERENCES rockdev.detector_candidates_v4(id) ON DELETE RESTRICT,
  source_component_cells_sha256 text NOT NULL CHECK (source_component_cells_sha256 ~ '^[a-f0-9]{64}$'),
  d8_trace_cells_sha256 text NOT NULL CHECK (d8_trace_cells_sha256 ~ '^[a-f0-9]{64}$'),
  landing_patch_cells_sha256 text NOT NULL CHECK (landing_patch_cells_sha256 ~ '^[a-f0-9]{64}$'),
  nms_rank integer NOT NULL CHECK (nms_rank > 0),
  nms_evidence_sha256 text NOT NULL CHECK (nms_evidence_sha256 ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE rockdev.detector_candidate_features_v4 (
  candidate_id uuid PRIMARY KEY REFERENCES rockdev.detector_candidates_v4(id) ON DELETE RESTRICT,
  width smallint NOT NULL DEFAULT 16 CHECK (width = 16),
  height smallint NOT NULL DEFAULT 16 CHECK (height = 16),
  slope double precision[] NOT NULL CHECK (rockdev.detector_channel_is_normalized(slope)),
  roughness double precision[] NOT NULL CHECK (rockdev.detector_channel_is_normalized(roughness)),
  local_relief double precision[] NOT NULL CHECK (rockdev.detector_channel_is_normalized(local_relief)),
  curvature double precision[] NOT NULL CHECK (rockdev.detector_channel_is_normalized(curvature)),
  feature_sha256 text NOT NULL UNIQUE CHECK (feature_sha256 ~ '^[a-f0-9]{64}$'),
  imported_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Candidate evidence uploads are shared with the established protected-media
-- gateway.  Exactly one immutable candidate epoch is bound to each intent and
-- verified photo; old rows keep their original v1 candidate reference.
ALTER TABLE rockdev.detector_evidence_upload_intents
  ALTER COLUMN candidate_id DROP NOT NULL,
  ADD COLUMN candidate_v4_id uuid REFERENCES rockdev.detector_candidates_v4(id) ON DELETE RESTRICT,
  ADD CONSTRAINT rockdev_detector_evidence_one_candidate_epoch CHECK (
    (candidate_id IS NULL) <> (candidate_v4_id IS NULL)
  );
CREATE INDEX rockdev_detector_evidence_intent_v4_candidate_idx
ON rockdev.detector_evidence_upload_intents (candidate_v4_id)
WHERE candidate_v4_id IS NOT NULL;

ALTER TABLE rockdev.detector_evidence_photos
  ALTER COLUMN candidate_id DROP NOT NULL,
  ADD COLUMN candidate_v4_id uuid REFERENCES rockdev.detector_candidates_v4(id) ON DELETE RESTRICT,
  ADD CONSTRAINT rockdev_detector_evidence_photo_one_candidate_epoch CHECK (
    (candidate_id IS NULL) <> (candidate_v4_id IS NULL)
  );
CREATE INDEX rockdev_detector_evidence_photo_v4_candidate_idx
ON rockdev.detector_evidence_photos (candidate_v4_id)
WHERE candidate_v4_id IS NOT NULL;

ALTER TABLE rockdev.boulders
  ADD COLUMN originating_candidate_v4_id uuid
    REFERENCES rockdev.detector_candidates_v4(id) ON DELETE RESTRICT,
  DROP CONSTRAINT rockdev_boulder_detector_origin_complete,
  ADD CONSTRAINT rockdev_boulder_detector_origin_complete CHECK (
    (creation_origin = 'DETECTOR' AND
      ((originating_candidate_id IS NULL) <> (originating_candidate_v4_id IS NULL)))
    OR (creation_origin <> 'DETECTOR' AND originating_candidate_id IS NULL
      AND originating_candidate_v4_id IS NULL)
  );
CREATE UNIQUE INDEX rockdev_boulder_originating_candidate_v4_unique
ON rockdev.boulders (originating_candidate_v4_id)
WHERE originating_candidate_v4_id IS NOT NULL;

CREATE FUNCTION rockdev.reject_boulder_v4_origin_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.originating_candidate_v4_id IS DISTINCT FROM NEW.originating_candidate_v4_id THEN
    RAISE EXCEPTION 'v2 Boulder detector provenance is immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER rockdev_boulder_v4_origin_immutable
BEFORE UPDATE OF originating_candidate_v4_id ON rockdev.boulders
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_boulder_v4_origin_change();
REVOKE ALL ON FUNCTION rockdev.reject_boulder_v4_origin_change() FROM PUBLIC;

CREATE TABLE rockdev.detector_candidate_reviews_v4 (
  id uuid PRIMARY KEY,
  candidate_id uuid NOT NULL REFERENCES rockdev.detector_candidates_v4(id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL,
  label rockdev.detector_label_value NOT NULL,
  note text CHECK (note IS NULL OR length(note) <= 2000),
  evidence_photo_id uuid REFERENCES rockdev.detector_evidence_photos(id) ON DELETE RESTRICT,
  observation_location geometry(Point, 4326),
  observation_accuracy_metres double precision,
  observed_at timestamptz,
  potential smallint,
  reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (candidate_id, actor_user_id),
  CHECK (
    (label = 'UNSURE' AND evidence_photo_id IS NULL AND observation_location IS NULL
      AND observation_accuracy_metres IS NULL AND observed_at IS NULL AND potential IS NULL)
    OR (label = 'POSITIVE' AND evidence_photo_id IS NOT NULL
      AND observation_location IS NOT NULL AND observation_accuracy_metres BETWEEN 0 AND 30
      AND observed_at IS NOT NULL AND potential BETWEEN 1 AND 3)
    OR (label = 'NEGATIVE' AND evidence_photo_id IS NOT NULL
      AND observation_location IS NOT NULL AND observation_accuracy_metres BETWEEN 0 AND 30
      AND observed_at IS NOT NULL AND potential IS NULL
      AND note IS NOT NULL AND length(btrim(note)) BETWEEN 1 AND 2000)
  )
);

CREATE TABLE rockdev.detector_resolved_labels_v4 (
  id uuid PRIMARY KEY,
  candidate_id uuid NOT NULL UNIQUE REFERENCES rockdev.detector_candidates_v4(id) ON DELETE RESTRICT,
  review_id uuid NOT NULL UNIQUE REFERENCES rockdev.detector_candidate_reviews_v4(id) ON DELETE RESTRICT,
  label rockdev.detector_label_value NOT NULL CHECK (label IN ('POSITIVE', 'NEGATIVE')),
  evidence_photo_id uuid NOT NULL REFERENCES rockdev.detector_evidence_photos(id) ON DELETE RESTRICT,
  potential smallint,
  note text,
  observation_location geometry(Point, 4326) NOT NULL,
  observation_accuracy_metres double precision NOT NULL CHECK (
    observation_accuracy_metres BETWEEN 0 AND 30
  ),
  observed_at timestamptz NOT NULL,
  sector_id uuid REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  boulder_id uuid REFERENCES rockdev.boulders(id) ON DELETE RESTRICT,
  resolved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (
    (label = 'POSITIVE' AND potential BETWEEN 1 AND 3
      AND sector_id IS NOT NULL AND boulder_id IS NOT NULL)
    OR (label = 'NEGATIVE' AND potential IS NULL AND sector_id IS NULL AND boulder_id IS NULL
      AND note IS NOT NULL AND length(btrim(note)) BETWEEN 1 AND 2000)
  )
);

CREATE TABLE rockdev.detector_field_negative_suppressions_v4 (
  id uuid PRIMARY KEY,
  resolved_label_id uuid NOT NULL UNIQUE
    REFERENCES rockdev.detector_resolved_labels_v4(id) ON DELETE RESTRICT,
  candidate_id uuid NOT NULL UNIQUE REFERENCES rockdev.detector_candidates_v4(id) ON DELETE RESTRICT,
  location geometry(Point, 4326) NOT NULL,
  radius_metres integer NOT NULL DEFAULT 250 CHECK (radius_metres = 250),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (NOT ST_IsEmpty(location))
);
CREATE INDEX rockdev_detector_field_negative_v4_location_idx
ON rockdev.detector_field_negative_suppressions_v4 USING gist (location);

CREATE TABLE rockdev.detector_field_confirmations_v4 (
  id uuid PRIMARY KEY,
  resolved_label_id uuid NOT NULL UNIQUE
    REFERENCES rockdev.detector_resolved_labels_v4(id) ON DELETE RESTRICT,
  candidate_id uuid NOT NULL UNIQUE REFERENCES rockdev.detector_candidates_v4(id) ON DELETE RESTRICT,
  sector_id uuid NOT NULL REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  boulder_id uuid NOT NULL UNIQUE REFERENCES rockdev.boulders(id) ON DELETE RESTRICT,
  protected_photo_id uuid NOT NULL UNIQUE REFERENCES rockdev.protected_photos(id) ON DELETE RESTRICT,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE rockdev.detector_training_snapshot_items_v2
  ADD COLUMN candidate_v4_id uuid REFERENCES rockdev.detector_candidates_v4(id) ON DELETE RESTRICT,
  ADD COLUMN resolved_label_v4_id uuid
    REFERENCES rockdev.detector_resolved_labels_v4(id) ON DELETE RESTRICT,
  DROP CONSTRAINT rockdev_detector_training_item_v2_shape,
  ADD CONSTRAINT rockdev_detector_training_item_v2_shape CHECK (
    (source_kind = 'CANDIDATE_LABEL' AND manual_boulder_evidence_id IS NULL AND (
      (candidate_id IS NOT NULL AND resolved_label_id IS NOT NULL
        AND candidate_v4_id IS NULL AND resolved_label_v4_id IS NULL)
      OR (candidate_id IS NULL AND resolved_label_id IS NULL
        AND candidate_v4_id IS NOT NULL AND resolved_label_v4_id IS NOT NULL)
    ))
    OR (source_kind = 'MANUAL_BOULDER' AND candidate_id IS NULL
      AND resolved_label_id IS NULL AND candidate_v4_id IS NULL
      AND resolved_label_v4_id IS NULL AND manual_boulder_evidence_id IS NOT NULL
      AND effective_label = 'POSITIVE')
  );
CREATE UNIQUE INDEX rockdev_detector_training_item_v2_legacy_candidate_unique
ON rockdev.detector_training_snapshot_items_v2 (snapshot_id, candidate_id)
WHERE candidate_id IS NOT NULL;
CREATE UNIQUE INDEX rockdev_detector_training_item_v2_v4_candidate_unique
ON rockdev.detector_training_snapshot_items_v2 (snapshot_id, candidate_v4_id)
WHERE candidate_v4_id IS NOT NULL;

CREATE TABLE rockdev.detector_training_receipts_v2 (
  id uuid PRIMARY KEY,
  snapshot_id uuid NOT NULL UNIQUE
    REFERENCES rockdev.detector_training_snapshots_v2(id) ON DELETE RESTRICT,
  model_version text NOT NULL UNIQUE REFERENCES rockdev.detector_models(version) ON DELETE RESTRICT,
  model jsonb NOT NULL CHECK (jsonb_typeof(model) = 'object'),
  receipt jsonb NOT NULL CHECK (jsonb_typeof(receipt) = 'object'),
  receipt_sha256 text NOT NULL UNIQUE CHECK (receipt_sha256 ~ '^[a-f0-9]{64}$'),
  model_sha256 text NOT NULL UNIQUE CHECK (model_sha256 ~ '^[a-f0-9]{64}$'),
  published_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE rockdev.detector_generation_audit (
  id uuid PRIMARY KEY,
  actor_user_id uuid,
  actor_service text,
  action text NOT NULL CHECK (action ~ '^detector\.generation\.[a-z0-9._-]+$'),
  target_id uuid NOT NULL,
  detail jsonb NOT NULL CHECK (jsonb_typeof(detail) = 'object'),
  detail_sha256 text NOT NULL CHECK (detail_sha256 ~ '^[a-f0-9]{64}$'),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((actor_user_id IS NULL) <> (actor_service IS NULL))
);

CREATE TABLE rockdev.detector_generation_outbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id uuid NOT NULL UNIQUE,
  aggregate_id uuid NOT NULL,
  event_kind text NOT NULL CHECK (event_kind ~ '^detector\.generation\.[a-z0-9._-]+$'),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

REVOKE ALL ON FUNCTION rockdev.detector_generation_configuration_valid(jsonb) FROM PUBLIC;

DO $immutable_triggers$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'detector_generation_profiles', 'detector_generation_shadow_comparisons',
    'detector_generation_activations', 'detector_jobs_v4', 'detector_job_status_events_v4',
    'detector_runs_v4', 'detector_candidates_v4', 'detector_candidate_generation_evidence',
    'detector_candidate_features_v4', 'detector_candidate_reviews_v4',
    'detector_resolved_labels_v4', 'detector_field_negative_suppressions_v4',
    'detector_field_confirmations_v4', 'detector_training_receipts_v2',
    'detector_generation_audit', 'detector_generation_outbox'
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
      rockdev.detector_generation_profiles,
      rockdev.detector_generation_shadow_comparisons,
      rockdev.detector_generation_activations,
      rockdev.detector_jobs_v4,
      rockdev.detector_job_status_events_v4,
      rockdev.detector_runs_v4,
      rockdev.detector_candidates_v4,
      rockdev.detector_candidate_generation_evidence,
      rockdev.detector_candidate_features_v4,
      rockdev.detector_candidate_reviews_v4,
      rockdev.detector_resolved_labels_v4,
      rockdev.detector_field_negative_suppressions_v4,
      rockdev.detector_field_confirmations_v4,
      rockdev.detector_training_receipts_v2,
      rockdev.detector_generation_audit,
      rockdev.detector_generation_outbox
    TO rockdev_api;
    GRANT USAGE, SELECT ON SEQUENCE
      rockdev.detector_job_status_events_v4_id_seq,
      rockdev.detector_generation_outbox_id_seq
    TO rockdev_api;
    GRANT EXECUTE ON FUNCTION rockdev.detector_generation_configuration_valid(jsonb) TO rockdev_api;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_terrain_detector_worker') THEN
    GRANT SELECT ON TABLE
      rockdev.detector_generation_profiles,
      rockdev.detector_generation_activations,
      rockdev.detector_jobs_v4,
      rockdev.detector_job_status_events_v4,
      rockdev.detector_candidates_v4,
      rockdev.detector_candidate_features_v4
    TO rockdev_terrain_detector_worker;
    GRANT INSERT ON TABLE
      rockdev.detector_job_status_events_v4,
      rockdev.detector_runs_v4,
      rockdev.detector_candidates_v4,
      rockdev.detector_candidate_generation_evidence,
      rockdev.detector_candidate_features_v4
    TO rockdev_terrain_detector_worker;
    GRANT USAGE, SELECT ON SEQUENCE rockdev.detector_job_status_events_v4_id_seq
    TO rockdev_terrain_detector_worker;
  END IF;
END;
$conditional_grants$;
