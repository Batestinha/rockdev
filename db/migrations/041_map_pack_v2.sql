-- Portable map-pack v2 is a deterministic, uncompressed USTAR containing
-- exactly manifest.json, imagery PMTiles, and geology PMTiles. It remains
-- separate from bounded visible-region caching and from legacy v1 PMTiles.

CREATE TABLE rockdev.map_pack_requests_v2 (
  id uuid PRIMARY KEY,
  request_id uuid NOT NULL UNIQUE,
  actor_user_id uuid NOT NULL,
  catalog_version text NOT NULL CHECK (catalog_version ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$'),
  imagery_source_id text NOT NULL CHECK (imagery_source_id ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$'),
  imagery_source_version text NOT NULL CHECK (imagery_source_version ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$'),
  imagery_sha256 text NOT NULL CHECK (imagery_sha256 ~ '^[a-f0-9]{64}$'),
  imagery_byte_size bigint NOT NULL CHECK (imagery_byte_size > 0),
  geology_source_id text NOT NULL CHECK (geology_source_id ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$'),
  geology_source_version text NOT NULL CHECK (geology_source_version ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$'),
  geology_sha256 text NOT NULL CHECK (geology_sha256 ~ '^[a-f0-9]{64}$'),
  geology_byte_size bigint NOT NULL CHECK (geology_byte_size > 0),
  bounds geometry(Polygon, 4326) NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (imagery_source_id <> geology_source_id),
  CHECK (ST_IsValid(bounds) AND NOT ST_IsEmpty(bounds))
);

CREATE TABLE rockdev.map_pack_outbox_work_v2 (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pack_id uuid NOT NULL UNIQUE REFERENCES rockdev.map_pack_requests_v2(id) ON DELETE RESTRICT,
  work_kind text NOT NULL CHECK (work_kind = 'BUILD_PORTABLE_IMAGERY_GEOLOGY_V2'),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^[a-f0-9]{64}$'),
  enqueued_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE rockdev.map_pack_status_events_v2 (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pack_id uuid NOT NULL REFERENCES rockdev.map_pack_requests_v2(id) ON DELETE RESTRICT,
  state rockdev.map_pack_state NOT NULL,
  outer_byte_size bigint NOT NULL DEFAULT 0 CHECK (outer_byte_size BETWEEN 0 AND 17179869184),
  outer_sha256 text CHECK (outer_sha256 IS NULL OR outer_sha256 ~ '^[a-f0-9]{64}$'),
  file_name text CHECK (
    file_name IS NULL OR file_name ~ '^rockdev-arrabida-[a-f0-9]{64}\.rockdev-map-pack$'
  ),
  manifest_sha256 text CHECK (manifest_sha256 IS NULL OR manifest_sha256 ~ '^[a-f0-9]{64}$'),
  failure_code text CHECK (failure_code IS NULL OR failure_code ~ '^[a-z0-9][a-z0-9._-]{0,127}$'),
  detail jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(detail) = 'object'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz,
  CHECK ((state = 'READY') = (
    outer_sha256 IS NOT NULL AND file_name IS NOT NULL AND manifest_sha256 IS NOT NULL
      AND outer_byte_size > 0 AND expires_at IS NOT NULL
  )),
  CHECK ((state = 'FAILED') = (failure_code IS NOT NULL)),
  CHECK (file_name IS NULL OR file_name = 'rockdev-arrabida-' || outer_sha256 || '.rockdev-map-pack')
);
CREATE UNIQUE INDEX rockdev_map_pack_v2_one_ready_idx
ON rockdev.map_pack_status_events_v2 (pack_id) WHERE state = 'READY';
CREATE UNIQUE INDEX rockdev_map_pack_v2_one_building_idx
ON rockdev.map_pack_status_events_v2 (pack_id) WHERE state = 'BUILDING';
CREATE INDEX rockdev_map_pack_v2_status_latest_idx
ON rockdev.map_pack_status_events_v2 (pack_id, id DESC);

CREATE TABLE rockdev.map_pack_bundle_manifests_v2 (
  pack_id uuid PRIMARY KEY REFERENCES rockdev.map_pack_requests_v2(id) ON DELETE RESTRICT,
  contract text NOT NULL CHECK (contract = 'topomare.rockdev.map-pack.v2'),
  canonical_manifest jsonb NOT NULL CHECK (jsonb_typeof(canonical_manifest) = 'object'),
  manifest_sha256 text NOT NULL UNIQUE CHECK (manifest_sha256 ~ '^[a-f0-9]{64}$'),
  entry_names text[] NOT NULL CHECK (
    entry_names = ARRAY['manifest.json','maps/imagery.pmtiles','maps/geology.pmtiles']::text[]
  ),
  imagery_header jsonb NOT NULL CHECK (jsonb_typeof(imagery_header) = 'object'),
  geology_header jsonb NOT NULL CHECK (jsonb_typeof(geology_header) = 'object'),
  usage_class text NOT NULL CHECK (usage_class = 'NON_COMMERCIAL'),
  verified_at timestamptz NOT NULL
);

CREATE TABLE rockdev.map_pack_publication_intents_v2 (
  pack_id uuid PRIMARY KEY REFERENCES rockdev.map_pack_requests_v2(id) ON DELETE RESTRICT,
  manifest_sha256 text NOT NULL REFERENCES rockdev.map_pack_bundle_manifests_v2(manifest_sha256) ON DELETE RESTRICT,
  file_name text NOT NULL CHECK (file_name ~ '^rockdev-arrabida-[a-f0-9]{64}\.rockdev-map-pack$'),
  outer_sha256 text NOT NULL CHECK (outer_sha256 ~ '^[a-f0-9]{64}$'),
  outer_byte_size bigint NOT NULL CHECK (outer_byte_size BETWEEN 1 AND 17179869184),
  reread_sha256 text NOT NULL CHECK (reread_sha256 ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (file_name = 'rockdev-arrabida-' || outer_sha256 || '.rockdev-map-pack'),
  CHECK (outer_sha256 = reread_sha256)
);

CREATE TABLE rockdev.map_pack_retention_evidence_v2 (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pack_id uuid NOT NULL REFERENCES rockdev.map_pack_requests_v2(id) ON DELETE RESTRICT,
  object_kind text NOT NULL CHECK (object_kind IN ('STAGING', 'PORTABLE_V2')),
  phase text NOT NULL CHECK (phase IN ('SCHEDULED', 'ACKNOWLEDGED', 'FAILED')),
  object_name_sha256 text NOT NULL CHECK (object_name_sha256 ~ '^[a-f0-9]{64}$'),
  outer_sha256 text CHECK (outer_sha256 IS NULL OR outer_sha256 ~ '^[a-f0-9]{64}$'),
  byte_size bigint NOT NULL CHECK (byte_size BETWEEN 0 AND 17179869184),
  detail jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(detail) = 'object'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (pack_id, object_kind, phase)
);

DO $immutable_triggers$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'map_pack_requests_v2', 'map_pack_outbox_work_v2', 'map_pack_status_events_v2',
    'map_pack_bundle_manifests_v2', 'map_pack_publication_intents_v2',
    'map_pack_retention_evidence_v2'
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
      rockdev.map_pack_requests_v2,
      rockdev.map_pack_outbox_work_v2,
      rockdev.map_pack_status_events_v2
    TO rockdev_api;
    GRANT USAGE, SELECT ON SEQUENCE
      rockdev.map_pack_outbox_work_v2_id_seq,
      rockdev.map_pack_status_events_v2_id_seq
    TO rockdev_api;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_map_pack_worker') THEN
    GRANT SELECT ON TABLE
      rockdev.map_pack_requests_v2,
      rockdev.map_pack_outbox_work_v2,
      rockdev.map_pack_status_events_v2,
      rockdev.map_pack_bundle_manifests_v2,
      rockdev.map_pack_publication_intents_v2
    TO rockdev_map_pack_worker;
    GRANT INSERT ON TABLE
      rockdev.map_pack_status_events_v2,
      rockdev.map_pack_bundle_manifests_v2,
      rockdev.map_pack_publication_intents_v2,
      rockdev.map_pack_retention_evidence_v2
    TO rockdev_map_pack_worker;
    GRANT USAGE, SELECT ON SEQUENCE
      rockdev.map_pack_status_events_v2_id_seq,
      rockdev.map_pack_retention_evidence_v2_id_seq
    TO rockdev_map_pack_worker;
  END IF;
END;
$conditional_grants$;
