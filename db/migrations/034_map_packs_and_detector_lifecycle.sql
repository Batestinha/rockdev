-- Rockdev-owned portable imagery packs and detector review lifecycle. Platform
-- subjects remain opaque UUIDs. Canonical Catalog state remains in RockDB.

CREATE TYPE rockdev.map_pack_state AS ENUM (
  'QUEUED', 'BUILDING', 'READY', 'FAILED', 'EXPIRED', 'PURGED'
);

CREATE TABLE rockdev.map_pack_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL UNIQUE,
  actor_user_id uuid NOT NULL,
  imagery_source_id text NOT NULL CHECK (
    imagery_source_id ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$'
  ),
  source_version text NOT NULL CHECK (
    source_version ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$'
  ),
  bounds geometry(Polygon, 4326) NOT NULL,
  maximum_zoom smallint NOT NULL CHECK (maximum_zoom BETWEEN 14 AND 19),
  estimated_tile_count integer NOT NULL CHECK (estimated_tile_count BETWEEN 1 AND 100000),
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (NOT ST_IsEmpty(bounds) AND ST_IsValid(bounds))
);

CREATE INDEX rockdev_map_pack_requests_actor_idx
ON rockdev.map_pack_requests (actor_user_id, requested_at DESC);

CREATE TABLE rockdev.map_pack_outbox_work (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pack_id uuid NOT NULL UNIQUE REFERENCES rockdev.map_pack_requests(id) ON DELETE RESTRICT,
  work_kind text NOT NULL DEFAULT 'BUILD_PORTABLE_IMAGERY' CHECK (
    work_kind = 'BUILD_PORTABLE_IMAGERY'
  ),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(payload) = 'object'),
  enqueued_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX rockdev_map_pack_outbox_work_order_idx
ON rockdev.map_pack_outbox_work (enqueued_at, id);

CREATE TABLE rockdev.map_pack_status_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pack_id uuid NOT NULL REFERENCES rockdev.map_pack_requests(id) ON DELETE RESTRICT,
  state rockdev.map_pack_state NOT NULL,
  tile_count integer NOT NULL DEFAULT 0 CHECK (tile_count BETWEEN 0 AND 100000),
  byte_size bigint NOT NULL DEFAULT 0 CHECK (byte_size BETWEEN 0 AND 8589934592),
  sha256 text CHECK (sha256 IS NULL OR sha256 ~ '^[a-f0-9]{64}$'),
  file_name text CHECK (
    file_name IS NULL OR file_name ~ '^rockdev-ortofotos2025-[a-f0-9]{64}\.pmtiles$'
  ),
  failure_code text CHECK (
    failure_code IS NULL OR failure_code ~ '^[a-z0-9][a-z0-9._-]{0,127}$'
  ),
  detail jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(detail) = 'object'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz,
  CHECK ((state = 'READY') = (sha256 IS NOT NULL AND file_name IS NOT NULL AND expires_at IS NOT NULL)),
  CHECK ((state = 'FAILED') = (failure_code IS NOT NULL))
);

CREATE UNIQUE INDEX rockdev_map_pack_one_ready_idx
ON rockdev.map_pack_status_events (pack_id) WHERE state = 'READY';
CREATE UNIQUE INDEX rockdev_map_pack_one_building_idx
ON rockdev.map_pack_status_events (pack_id) WHERE state = 'BUILDING';
CREATE INDEX rockdev_map_pack_status_latest_idx
ON rockdev.map_pack_status_events (pack_id, id DESC);

-- The filesystem rename and the READY event cannot share a PostgreSQL
-- transaction. Bind the verified content-addressed target first so a restarted
-- worker can reconcile either side of that small crash window without scanning
-- or guessing filenames.
CREATE TABLE rockdev.map_pack_publication_intents (
  pack_id uuid PRIMARY KEY REFERENCES rockdev.map_pack_requests(id) ON DELETE RESTRICT,
  file_name text NOT NULL CHECK (
    file_name ~ '^rockdev-ortofotos2025-[a-f0-9]{64}\.pmtiles$'
  ),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  byte_size bigint NOT NULL CHECK (byte_size BETWEEN 1 AND 8589934592),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (file_name = 'rockdev-ortofotos2025-' || sha256 || '.pmtiles')
);

CREATE TABLE rockdev.map_pack_retention_evidence (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pack_id uuid NOT NULL REFERENCES rockdev.map_pack_requests(id) ON DELETE RESTRICT,
  object_kind text NOT NULL CHECK (object_kind IN ('STAGING', 'PORTABLE')),
  phase text NOT NULL CHECK (phase IN ('SCHEDULED', 'COMPLETED', 'FAILED')),
  file_name text NOT NULL CHECK (
    (object_kind = 'PORTABLE' AND file_name ~ '^rockdev-ortofotos2025-[a-f0-9]{64}\.pmtiles$')
    OR (object_kind = 'STAGING' AND file_name ~ '^staging-[a-f0-9-]{36}\.part$')
  ),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  byte_size bigint NOT NULL CHECK (byte_size BETWEEN 0 AND 8589934592),
  detail jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(detail) = 'object'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (object_kind = 'STAGING' OR byte_size > 0),
  UNIQUE (pack_id, object_kind, phase)
);

CREATE TYPE rockdev.detector_label_value AS ENUM ('POSITIVE', 'NEGATIVE', 'UNSURE');

CREATE TABLE rockdev.geospatial_source_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_release_id uuid NOT NULL UNIQUE
    REFERENCES rockdev.geospatial_source_releases(id) ON DELETE RESTRICT,
  approved_by uuid NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 2000),
  approved_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE rockdev.detector_candidate_reviews (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  candidate_id uuid NOT NULL REFERENCES rockdev.detector_candidates(id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL,
  label rockdev.detector_label_value NOT NULL,
  note text CHECK (note IS NULL OR length(note) <= 2000),
  photo_object_id uuid REFERENCES rockdev.protected_photos(id) ON DELETE RESTRICT,
  reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (candidate_id, actor_user_id)
);

CREATE TABLE rockdev.detector_candidate_adjudications (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  candidate_id uuid NOT NULL UNIQUE REFERENCES rockdev.detector_candidates(id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL,
  label rockdev.detector_label_value NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 2000),
  adjudicated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE rockdev.detector_training_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  region_id text NOT NULL CHECK (region_id ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$'),
  label_count integer NOT NULL CHECK (label_count >= 300),
  positive_count integer NOT NULL CHECK (positive_count >= 60),
  negative_count integer NOT NULL CHECK (negative_count >= 60),
  holdout_block_size_metres integer NOT NULL DEFAULT 2000 CHECK (holdout_block_size_metres = 2000),
  model_version text NOT NULL CHECK (model_version ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$'),
  model_sha256 text NOT NULL CHECK (model_sha256 ~ '^[a-f0-9]{64}$'),
  label_set_sha256 text NOT NULL CHECK (label_set_sha256 ~ '^[a-f0-9]{64}$'),
  holdout_predicted_positives integer NOT NULL CHECK (holdout_predicted_positives >= 100),
  holdout_true_positives integer NOT NULL CHECK (
    holdout_true_positives BETWEEN 0 AND holdout_predicted_positives
  ),
  holdout_precision double precision NOT NULL CHECK (holdout_precision >= 0.75 AND holdout_precision <= 1),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (region_id, label_count)
);

DO $immutable_triggers$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'map_pack_requests',
    'map_pack_outbox_work',
    'map_pack_status_events',
    'map_pack_publication_intents',
    'map_pack_retention_evidence',
    'geospatial_source_approvals',
    'detector_candidate_reviews',
    'detector_candidate_adjudications',
    'detector_training_events'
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

DO $conditional_grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_api') THEN
    GRANT SELECT, INSERT ON TABLE
      rockdev.map_pack_requests,
      rockdev.map_pack_outbox_work,
      rockdev.map_pack_status_events,
      rockdev.geospatial_source_approvals,
      rockdev.detector_candidate_reviews,
      rockdev.detector_candidate_adjudications,
      rockdev.detector_training_events
    TO rockdev_api;
    GRANT USAGE, SELECT ON SEQUENCE
      rockdev.map_pack_status_events_id_seq,
      rockdev.map_pack_outbox_work_id_seq,
      rockdev.detector_candidate_reviews_id_seq,
      rockdev.detector_candidate_adjudications_id_seq
    TO rockdev_api;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_map_pack_worker') THEN
    GRANT SELECT ON TABLE
      rockdev.map_pack_requests,
      rockdev.map_pack_outbox_work,
      rockdev.map_pack_status_events,
      rockdev.map_pack_publication_intents
    TO rockdev_map_pack_worker;
    GRANT SELECT, INSERT ON TABLE
      rockdev.map_pack_status_events,
      rockdev.map_pack_publication_intents,
      rockdev.map_pack_retention_evidence
    TO rockdev_map_pack_worker;
    GRANT USAGE, SELECT ON SEQUENCE
      rockdev.map_pack_status_events_id_seq,
      rockdev.map_pack_retention_evidence_id_seq
    TO rockdev_map_pack_worker;
  END IF;
END;
$conditional_grants$;
