-- Operational boulder-detector evidence, training, and status lifecycle.
--
-- This migration extends the historical detector import tables without
-- rewriting their retained v1/v2 rows. All new evidence is append-only and
-- remains inside the Rockdev schema. Platform subjects are opaque UUIDs.

CREATE TYPE rockdev.detector_kind AS ENUM (
  'HEURISTIC_BOOTSTRAP',
  'COMPACT_CNN'
);

CREATE TYPE rockdev.detector_source_artifact_kind AS ENUM (
  'SOURCE_MANIFEST',
  'LIDAR_COG',
  'LAND_AOI'
);

CREATE TYPE rockdev.detector_upload_event_kind AS ENUM (
  'COMPLETED',
  'REJECTED',
  'EXPIRED'
);

CREATE TYPE rockdev.detector_snapshot_partition AS ENUM ('TRAIN', 'HOLDOUT');
CREATE TYPE rockdev.detector_job_state AS ENUM (
  'QUEUED',
  'STARTED',
  'SOURCE_VERIFIED',
  'CANDIDATES_GENERATED',
  'RUN_IMPORTED',
  'FEATURES_IMPORTED',
  'SUCCEEDED',
  'FAILED'
);
CREATE TYPE rockdev.detector_model_state AS ENUM ('PUBLISHED', 'ACTIVE', 'STALE');

ALTER TYPE rockdev.detector_candidate_decision
  ADD VALUE IF NOT EXISTS 'SUPPRESSED_FIELD_NEGATIVE';
ALTER TYPE rockdev.detector_candidate_decision
  ADD VALUE IF NOT EXISTS 'SUPPRESSED_PROMOTED';
ALTER TYPE rockdev.detector_candidate_decision
  ADD VALUE IF NOT EXISTS 'CONTEXT_ONLY';

CREATE FUNCTION rockdev.detector_channel_is_normalized(channel double precision[])
RETURNS boolean
LANGUAGE sql
IMMUTABLE
STRICT
PARALLEL SAFE
AS $$
  SELECT cardinality(channel) = 256
    AND NOT EXISTS (
      SELECT 1 FROM unnest(channel) AS value
      WHERE value IS NULL OR value < -1 OR value > 1
    )
$$;

ALTER TABLE rockdev.detector_models
  ADD COLUMN detector_kind rockdev.detector_kind NOT NULL DEFAULT 'COMPACT_CNN',
  ADD COLUMN training_snapshot_sha256 text CHECK (
    training_snapshot_sha256 IS NULL OR training_snapshot_sha256 ~ '^[a-f0-9]{64}$'
  ),
  ADD COLUMN training_receipt_sha256 text CHECK (
    training_receipt_sha256 IS NULL OR training_receipt_sha256 ~ '^[a-f0-9]{64}$'
  );
ALTER TABLE rockdev.detector_models
  ALTER COLUMN detector_kind DROP DEFAULT;

ALTER TABLE rockdev.detector_runs
  ALTER COLUMN model_version DROP NOT NULL,
  ADD COLUMN detector_kind rockdev.detector_kind NOT NULL DEFAULT 'COMPACT_CNN',
  ADD COLUMN job_contract_version smallint NOT NULL DEFAULT 1 CHECK (
    job_contract_version BETWEEN 1 AND 3
  ),
  ADD COLUMN training_snapshot_sha256 text CHECK (
    training_snapshot_sha256 IS NULL OR training_snapshot_sha256 ~ '^[a-f0-9]{64}$'
  ),
  ADD COLUMN training_receipt_sha256 text CHECK (
    training_receipt_sha256 IS NULL OR training_receipt_sha256 ~ '^[a-f0-9]{64}$'
  ),
  ADD COLUMN job_id uuid,
  ADD CONSTRAINT rockdev_detector_run_job_binding CHECK (
    job_contract_version < 3 OR job_id IS NOT NULL
  ),
  ADD CONSTRAINT rockdev_detector_run_v3_shape CHECK (
    job_contract_version < 3
    OR (
      detector_kind = 'HEURISTIC_BOOTSTRAP'
      AND mode = 'SHADOW'
      AND model_version IS NULL
      AND training_snapshot_sha256 IS NULL
      AND training_receipt_sha256 IS NULL
      AND validation_sample_size = 0
      AND validation_true_positives = 0
      AND validation_precision = 0
    )
    OR (
      detector_kind = 'COMPACT_CNN'
      AND model_version IS NOT NULL
      AND training_snapshot_sha256 IS NOT NULL
      AND training_receipt_sha256 IS NOT NULL
    )
  );
ALTER TABLE rockdev.detector_runs
  ALTER COLUMN detector_kind DROP DEFAULT,
  ALTER COLUMN job_contract_version DROP DEFAULT;

ALTER TABLE rockdev.detector_candidates
  ALTER COLUMN model_score DROP NOT NULL,
  ADD COLUMN stable_key text CHECK (
    stable_key IS NULL OR stable_key ~ '^[a-f0-9]{64}$'
  );
CREATE UNIQUE INDEX rockdev_detector_candidates_run_stable_key_idx
ON rockdev.detector_candidates (run_id, stable_key)
WHERE stable_key IS NOT NULL;
CREATE UNIQUE INDEX rockdev_detector_runs_job_id_idx
ON rockdev.detector_runs (job_id)
WHERE job_id IS NOT NULL;

CREATE TABLE rockdev.detector_source_artifacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_release_id uuid NOT NULL
    REFERENCES rockdev.geospatial_source_releases(id) ON DELETE RESTRICT,
  artifact_kind rockdev.detector_source_artifact_kind NOT NULL,
  file_name text NOT NULL CHECK (
    file_name ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$'
  ),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  byte_size bigint NOT NULL CHECK (byte_size > 0 AND byte_size <= 68719476736),
  registered_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (source_release_id, artifact_kind),
  UNIQUE (source_release_id, file_name)
);

CREATE TABLE rockdev.detector_source_registrations (
  source_release_id uuid PRIMARY KEY
    REFERENCES rockdev.geospatial_source_releases(id) ON DELETE RESTRICT,
  map_catalog_version text NOT NULL CHECK (
    map_catalog_version ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$'
  ),
  source_manifest_sha256 text NOT NULL CHECK (
    source_manifest_sha256 ~ '^[a-f0-9]{64}$'
  ),
  registered_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE rockdev.detector_feature_batches (
  id uuid PRIMARY KEY,
  run_id uuid NOT NULL REFERENCES rockdev.detector_runs(id) ON DELETE RESTRICT,
  batch_index integer NOT NULL CHECK (batch_index BETWEEN 0 AND 100000),
  item_count integer NOT NULL CHECK (item_count BETWEEN 1 AND 250),
  payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^[a-f0-9]{64}$'),
  imported_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (run_id, batch_index),
  UNIQUE (run_id, payload_sha256)
);

CREATE TABLE rockdev.detector_candidate_features (
  candidate_id uuid PRIMARY KEY
    REFERENCES rockdev.detector_candidates(id) ON DELETE RESTRICT,
  batch_id uuid NOT NULL REFERENCES rockdev.detector_feature_batches(id) ON DELETE RESTRICT,
  batch_position smallint NOT NULL CHECK (batch_position BETWEEN 0 AND 249),
  width smallint NOT NULL DEFAULT 16 CHECK (width = 16),
  height smallint NOT NULL DEFAULT 16 CHECK (height = 16),
  slope double precision[] NOT NULL CHECK (rockdev.detector_channel_is_normalized(slope)),
  roughness double precision[] NOT NULL CHECK (rockdev.detector_channel_is_normalized(roughness)),
  local_relief double precision[] NOT NULL CHECK (rockdev.detector_channel_is_normalized(local_relief)),
  curvature double precision[] NOT NULL CHECK (rockdev.detector_channel_is_normalized(curvature)),
  feature_sha256 text NOT NULL CHECK (feature_sha256 ~ '^[a-f0-9]{64}$'),
  imported_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (batch_id, batch_position)
);

CREATE TABLE rockdev.detector_evidence_upload_intents (
  id uuid PRIMARY KEY,
  candidate_id uuid NOT NULL REFERENCES rockdev.detector_candidates(id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL,
  mutation_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  original_file_name text NOT NULL CHECK (length(btrim(original_file_name)) BETWEEN 1 AND 255),
  staged_object_key text NOT NULL UNIQUE CHECK (
    staged_object_key = 'staged/rockdev/' || id::text
  ),
  expected_sha256 text NOT NULL CHECK (expected_sha256 ~ '^[a-f0-9]{64}$'),
  expected_byte_size bigint NOT NULL CHECK (expected_byte_size BETWEEN 1 AND 33554432),
  expected_mime_type text NOT NULL CHECK (expected_mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  expected_width integer NOT NULL CHECK (expected_width BETWEEN 1 AND 20000),
  expected_height integer NOT NULL CHECK (expected_height BETWEEN 1 AND 20000),
  captured_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  UNIQUE (actor_user_id, mutation_id),
  CHECK (expires_at > created_at)
);

CREATE TABLE rockdev.detector_evidence_upload_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  upload_intent_id uuid NOT NULL
    REFERENCES rockdev.detector_evidence_upload_intents(id) ON DELETE RESTRICT,
  event_kind rockdev.detector_upload_event_kind NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(detail) = 'object'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX rockdev_detector_evidence_upload_terminal_idx
ON rockdev.detector_evidence_upload_events (upload_intent_id);

CREATE TABLE rockdev.detector_evidence_retention_ledger (
  id uuid PRIMARY KEY,
  upload_intent_id uuid NOT NULL UNIQUE
    REFERENCES rockdev.detector_evidence_upload_intents(id) ON DELETE RESTRICT,
  staged_object_key text NOT NULL UNIQUE CHECK (
    staged_object_key = 'staged/rockdev/' || upload_intent_id::text
  ),
  expected_sha256 text NOT NULL CHECK (expected_sha256 ~ '^[a-f0-9]{64}$'),
  expected_byte_size bigint NOT NULL CHECK (expected_byte_size BETWEEN 1 AND 33554432),
  expected_mime_type text NOT NULL CHECK (
    expected_mime_type IN ('image/jpeg', 'image/png', 'image/webp')
  ),
  expected_width integer NOT NULL CHECK (expected_width BETWEEN 1 AND 20000),
  expected_height integer NOT NULL CHECK (expected_height BETWEEN 1 AND 20000),
  upload_expires_at timestamptz NOT NULL,
  terminal_kind rockdev.detector_upload_event_kind NOT NULL CHECK (
    terminal_kind IN ('REJECTED', 'EXPIRED')
  ),
  gateway_rejection_code rockdev.upload_gateway_rejection_code,
  gateway_rejection_receipt jsonb CHECK (
    gateway_rejection_receipt IS NULL OR jsonb_typeof(gateway_rejection_receipt) = 'object'
  ),
  gateway_rejection_receipt_sha256 text CHECK (
    gateway_rejection_receipt_sha256 IS NULL
    OR gateway_rejection_receipt_sha256 ~ '^[a-f0-9]{64}$'
  ),
  requested_by uuid NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 2000),
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  not_before timestamptz NOT NULL,
  CHECK (not_before >= requested_at + interval '7 days'),
  CHECK (
    (gateway_rejection_receipt IS NULL) = (gateway_rejection_receipt_sha256 IS NULL)
  ),
  CHECK (
    terminal_kind <> 'EXPIRED'
    OR (
      gateway_rejection_code IS NULL
      AND gateway_rejection_receipt IS NULL
      AND gateway_rejection_receipt_sha256 IS NULL
    )
  ),
  CHECK (
    gateway_rejection_receipt IS NULL
    OR (
      gateway_rejection_receipt->>'uploadId' = upload_intent_id::text
      AND gateway_rejection_receipt->>'stagedObjectKey' = staged_object_key
      AND gateway_rejection_receipt->>'expectedSha256' = expected_sha256
      AND (gateway_rejection_receipt->>'expectedByteSize')::bigint = expected_byte_size
      AND gateway_rejection_receipt->>'expectedMimeType' = expected_mime_type
      AND (gateway_rejection_receipt->>'expectedWidth')::integer = expected_width
      AND (gateway_rejection_receipt->>'expectedHeight')::integer = expected_height
      AND gateway_rejection_receipt->>'reason' = gateway_rejection_code::text
      AND gateway_rejection_receipt_sha256 =
        rockdev.upload_gateway_rejection_receipt_sha256(gateway_rejection_receipt)
    )
  )
);

CREATE TABLE rockdev.detector_evidence_photos (
  id uuid PRIMARY KEY,
  upload_intent_id uuid NOT NULL UNIQUE
    REFERENCES rockdev.detector_evidence_upload_intents(id) ON DELETE RESTRICT,
  candidate_id uuid NOT NULL REFERENCES rockdev.detector_candidates(id) ON DELETE RESTRICT,
  blob_id uuid NOT NULL REFERENCES rockdev.media_blobs(id) ON DELETE RESTRICT,
  uploader_user_id uuid NOT NULL,
  captured_at timestamptz NOT NULL,
  canonical_pixel_sha256 text NOT NULL CHECK (canonical_pixel_sha256 ~ '^[a-f0-9]{64}$'),
  pixel_decoder_sha256 text NOT NULL CHECK (pixel_decoder_sha256 ~ '^[a-f0-9]{64}$'),
  verified_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (candidate_id, id)
);

ALTER TABLE rockdev.detector_candidate_reviews
  ADD COLUMN review_version smallint NOT NULL DEFAULT 1 CHECK (review_version IN (1, 2)),
  ADD COLUMN evidence_photo_id uuid
    REFERENCES rockdev.detector_evidence_photos(id) ON DELETE RESTRICT,
  ADD COLUMN observation_location geometry(Point, 4326),
  ADD COLUMN observation_accuracy_metres double precision,
  ADD COLUMN observed_at timestamptz,
  ADD COLUMN potential smallint,
  ADD CONSTRAINT rockdev_detector_review_v2_shape CHECK (
    review_version = 1
    OR (
      label = 'UNSURE'
      AND evidence_photo_id IS NULL
      AND observation_location IS NULL
      AND observation_accuracy_metres IS NULL
      AND observed_at IS NULL
      AND potential IS NULL
    )
    OR (
      label = 'POSITIVE'
      AND evidence_photo_id IS NOT NULL
      AND observation_location IS NOT NULL
      AND observation_accuracy_metres BETWEEN 0 AND 30
      AND observed_at IS NOT NULL
      AND potential BETWEEN 1 AND 3
    )
    OR (
      label = 'NEGATIVE'
      AND evidence_photo_id IS NOT NULL
      AND observation_location IS NOT NULL
      AND observation_accuracy_metres BETWEEN 0 AND 30
      AND observed_at IS NOT NULL
      AND potential IS NULL
      AND note IS NOT NULL
      AND length(btrim(note)) BETWEEN 1 AND 2000
    )
  );

CREATE TABLE rockdev.detector_resolved_labels (
  id uuid PRIMARY KEY,
  candidate_id uuid NOT NULL UNIQUE
    REFERENCES rockdev.detector_candidates(id) ON DELETE RESTRICT,
  review_id bigint NOT NULL UNIQUE
    REFERENCES rockdev.detector_candidate_reviews(id) ON DELETE RESTRICT,
  label rockdev.detector_label_value NOT NULL CHECK (label IN ('POSITIVE', 'NEGATIVE')),
  evidence_photo_id uuid NOT NULL
    REFERENCES rockdev.detector_evidence_photos(id) ON DELETE RESTRICT,
  potential smallint,
  note text,
  observation_location geometry(Point, 4326) NOT NULL,
  observation_accuracy_metres double precision NOT NULL CHECK (
    observation_accuracy_metres BETWEEN 0 AND 30
  ),
  observed_at timestamptz NOT NULL,
  site_id uuid REFERENCES rockdev.development_sites(id) ON DELETE RESTRICT,
  resolved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (
    (label = 'POSITIVE' AND potential BETWEEN 1 AND 3 AND site_id IS NOT NULL)
    OR (
      label = 'NEGATIVE' AND potential IS NULL AND site_id IS NULL
      AND note IS NOT NULL AND length(btrim(note)) BETWEEN 1 AND 2000
    )
  )
);

CREATE TABLE rockdev.detector_field_negative_suppressions (
  id uuid PRIMARY KEY,
  resolved_label_id uuid NOT NULL UNIQUE
    REFERENCES rockdev.detector_resolved_labels(id) ON DELETE RESTRICT,
  candidate_id uuid NOT NULL UNIQUE
    REFERENCES rockdev.detector_candidates(id) ON DELETE RESTRICT,
  location geometry(Point, 4326) NOT NULL,
  radius_metres integer NOT NULL DEFAULT 250 CHECK (radius_metres = 250),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (NOT ST_IsEmpty(location))
);
CREATE INDEX rockdev_detector_field_negative_location_idx
ON rockdev.detector_field_negative_suppressions USING gist (location);

CREATE TABLE rockdev.detector_field_confirmations (
  id uuid PRIMARY KEY,
  resolved_label_id uuid NOT NULL UNIQUE
    REFERENCES rockdev.detector_resolved_labels(id) ON DELETE RESTRICT,
  candidate_id uuid NOT NULL UNIQUE
    REFERENCES rockdev.detector_candidates(id) ON DELETE RESTRICT,
  site_id uuid NOT NULL UNIQUE REFERENCES rockdev.development_sites(id) ON DELETE RESTRICT,
  boulder_id uuid NOT NULL UNIQUE REFERENCES rockdev.boulders(id) ON DELETE RESTRICT,
  protected_photo_id uuid NOT NULL UNIQUE
    REFERENCES rockdev.protected_photos(id) ON DELETE RESTRICT,
  scouting_visit_id uuid NOT NULL UNIQUE
    REFERENCES rockdev.scouting_visits(id) ON DELETE RESTRICT,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE rockdev.detector_label_corrections (
  id uuid PRIMARY KEY,
  candidate_id uuid NOT NULL REFERENCES rockdev.detector_candidates(id) ON DELETE RESTRICT,
  resolved_label_id uuid NOT NULL
    REFERENCES rockdev.detector_resolved_labels(id) ON DELETE RESTRICT,
  previous_label rockdev.detector_label_value NOT NULL CHECK (previous_label IN ('POSITIVE', 'NEGATIVE')),
  corrected_label rockdev.detector_label_value NOT NULL CHECK (corrected_label IN ('POSITIVE', 'NEGATIVE')),
  actor_user_id uuid NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 2000),
  corrected_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (previous_label <> corrected_label)
);
CREATE INDEX rockdev_detector_label_corrections_candidate_idx
ON rockdev.detector_label_corrections (candidate_id, corrected_at DESC, id DESC);

CREATE TABLE rockdev.detector_training_snapshots (
  id uuid PRIMARY KEY,
  region_id text NOT NULL CHECK (region_id ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$'),
  sequence integer NOT NULL CHECK (sequence > 0),
  cutoff_at timestamptz NOT NULL,
  label_count integer NOT NULL CHECK (label_count >= 300),
  positive_count integer NOT NULL CHECK (positive_count >= 60),
  negative_count integer NOT NULL CHECK (negative_count >= 60),
  spatial_block_size_metres integer NOT NULL DEFAULT 2000 CHECK (spatial_block_size_metres = 2000),
  split_algorithm text NOT NULL DEFAULT 'sha256-block-mod3-v1' CHECK (
    split_algorithm = 'sha256-block-mod3-v1'
  ),
  snapshot_sha256 text NOT NULL UNIQUE CHECK (snapshot_sha256 ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (region_id, sequence),
  UNIQUE (region_id, label_count),
  CHECK (label_count = positive_count + negative_count)
);

CREATE TABLE rockdev.detector_training_snapshot_items (
  snapshot_id uuid NOT NULL
    REFERENCES rockdev.detector_training_snapshots(id) ON DELETE RESTRICT,
  ordinal integer NOT NULL CHECK (ordinal >= 0),
  candidate_id uuid NOT NULL REFERENCES rockdev.detector_candidates(id) ON DELETE RESTRICT,
  resolved_label_id uuid NOT NULL
    REFERENCES rockdev.detector_resolved_labels(id) ON DELETE RESTRICT,
  effective_label rockdev.detector_label_value NOT NULL CHECK (effective_label IN ('POSITIVE', 'NEGATIVE')),
  spatial_block text NOT NULL CHECK (spatial_block ~ '^-?[0-9]+:-?[0-9]+$'),
  partition rockdev.detector_snapshot_partition NOT NULL,
  feature_sha256 text NOT NULL CHECK (feature_sha256 ~ '^[a-f0-9]{64}$'),
  PRIMARY KEY (snapshot_id, ordinal),
  UNIQUE (snapshot_id, candidate_id),
  UNIQUE (snapshot_id, resolved_label_id)
);
CREATE INDEX rockdev_detector_training_items_candidate_idx
ON rockdev.detector_training_snapshot_items (candidate_id, snapshot_id);

CREATE TABLE rockdev.detector_training_receipts (
  id uuid PRIMARY KEY,
  snapshot_id uuid NOT NULL UNIQUE
    REFERENCES rockdev.detector_training_snapshots(id) ON DELETE RESTRICT,
  model_version text NOT NULL UNIQUE
    REFERENCES rockdev.detector_models(version) ON DELETE RESTRICT,
  model jsonb NOT NULL CHECK (jsonb_typeof(model) = 'object'),
  receipt jsonb NOT NULL CHECK (jsonb_typeof(receipt) = 'object'),
  receipt_sha256 text NOT NULL UNIQUE CHECK (receipt_sha256 ~ '^[a-f0-9]{64}$'),
  model_sha256 text NOT NULL UNIQUE CHECK (model_sha256 ~ '^[a-f0-9]{64}$'),
  published_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE rockdev.detector_job_status_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id uuid NOT NULL UNIQUE,
  job_id uuid NOT NULL,
  job_sha256 text NOT NULL CHECK (job_sha256 ~ '^[a-f0-9]{64}$'),
  state rockdev.detector_job_state NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(detail) = 'object'),
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX rockdev_detector_job_status_idx
ON rockdev.detector_job_status_events (job_id, occurred_at DESC, id DESC);

CREATE TABLE rockdev.detector_model_status_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id uuid NOT NULL UNIQUE,
  model_version text NOT NULL REFERENCES rockdev.detector_models(version) ON DELETE RESTRICT,
  state rockdev.detector_model_state NOT NULL,
  shadow_run_id uuid REFERENCES rockdev.detector_runs(id) ON DELETE RESTRICT,
  correction_id uuid REFERENCES rockdev.detector_label_corrections(id) ON DELETE RESTRICT,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(detail) = 'object'),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((state = 'ACTIVE') = (shadow_run_id IS NOT NULL)),
  CHECK ((state = 'STALE') = (correction_id IS NOT NULL))
);
CREATE INDEX rockdev_detector_model_status_idx
ON rockdev.detector_model_status_events (model_version, occurred_at DESC, id DESC);

CREATE TABLE rockdev.detector_job_publications (
  id uuid PRIMARY KEY,
  activation_id uuid NOT NULL UNIQUE
    REFERENCES rockdev.detector_activations(id) ON DELETE RESTRICT,
  job_sha256 text NOT NULL UNIQUE CHECK (job_sha256 ~ '^[a-f0-9]{64}$'),
  job jsonb NOT NULL CHECK (jsonb_typeof(job) = 'object'),
  published_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

REVOKE ALL ON FUNCTION
  rockdev.detector_channel_is_normalized(double precision[])
FROM PUBLIC;

DO $immutable_triggers$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'detector_source_registrations',
    'detector_source_artifacts',
    'detector_feature_batches',
    'detector_candidate_features',
    'detector_evidence_upload_intents',
    'detector_evidence_upload_events',
    'detector_evidence_retention_ledger',
    'detector_evidence_photos',
    'detector_resolved_labels',
    'detector_field_negative_suppressions',
    'detector_field_confirmations',
    'detector_label_corrections',
    'detector_training_snapshots',
    'detector_training_snapshot_items',
    'detector_training_receipts',
    'detector_job_status_events',
    'detector_model_status_events',
    'detector_job_publications'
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

DO $detector_api_grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_api') THEN
    GRANT SELECT, INSERT ON TABLE
      rockdev.detector_source_registrations,
      rockdev.detector_source_artifacts,
      rockdev.detector_feature_batches,
      rockdev.detector_candidate_features,
      rockdev.detector_evidence_upload_intents,
      rockdev.detector_evidence_upload_events,
      rockdev.detector_evidence_retention_ledger,
      rockdev.detector_evidence_photos,
      rockdev.detector_resolved_labels,
      rockdev.detector_field_negative_suppressions,
      rockdev.detector_field_confirmations,
      rockdev.detector_label_corrections,
      rockdev.detector_training_snapshots,
      rockdev.detector_training_snapshot_items,
      rockdev.detector_training_receipts,
      rockdev.detector_job_status_events,
      rockdev.detector_model_status_events,
      rockdev.detector_job_publications
    TO rockdev_api;
    GRANT USAGE, SELECT ON SEQUENCE
      rockdev.detector_evidence_upload_events_id_seq,
      rockdev.detector_job_status_events_id_seq,
      rockdev.detector_model_status_events_id_seq
    TO rockdev_api;
    GRANT EXECUTE ON FUNCTION
      rockdev.detector_channel_is_normalized(double precision[])
    TO rockdev_api;
  END IF;
END;
$detector_api_grants$;
