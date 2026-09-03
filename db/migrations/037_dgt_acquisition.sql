-- Secure, credential-free DGT acquisition evidence. Platform remains the sole
-- credential authority; no login, password, cookie, grant, lease, signed URL,
-- provider error body, or physical path is persisted in this schema.

CREATE TYPE rockdev.dgt_collection_review_status AS ENUM (
  'DOWNLOADABLE', 'REVIEW_REQUIRED', 'POLICY_DRIFT', 'OUTSIDE_MAINLAND'
);
CREATE TYPE rockdev.dgt_acquisition_job_state AS ENUM (
  'QUEUED', 'DOWNLOADING', 'VALIDATING', 'PUBLISHING', 'COMPLETED',
  'CANCEL_REQUESTED', 'CANCELLED', 'FAILED', 'QUARANTINED'
);

CREATE TABLE rockdev.dgt_catalog_snapshots (
  id uuid PRIMARY KEY,
  mutation_id uuid NOT NULL UNIQUE,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  observed_at timestamptz NOT NULL,
  catalog_sha256 text NOT NULL CHECK (catalog_sha256 ~ '^[a-f0-9]{64}$'),
  normalized_catalog jsonb NOT NULL CHECK (jsonb_typeof(normalized_catalog) = 'object'),
  submitted_by_service text NOT NULL CHECK (submitted_by_service = 'rockdev.dgt.worker'),
  submitted_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX rockdev_dgt_catalog_snapshots_digest_idx
ON rockdev.dgt_catalog_snapshots (catalog_sha256, observed_at DESC, submitted_at DESC);

CREATE TABLE rockdev.dgt_collection_snapshots (
  id uuid PRIMARY KEY,
  catalog_snapshot_id uuid NOT NULL REFERENCES rockdev.dgt_catalog_snapshots(id) ON DELETE RESTRICT,
  provider_collection_id text NOT NULL CHECK (length(provider_collection_id) BETWEEN 1 AND 255),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 500),
  normalized_sha256 text NOT NULL CHECK (normalized_sha256 ~ '^[a-f0-9]{64}$'),
  extent geometry(Polygon, 4326),
  review_status rockdev.dgt_collection_review_status NOT NULL,
  matched_policy_id uuid,
  observed_at timestamptz NOT NULL,
  UNIQUE (catalog_snapshot_id, provider_collection_id),
  UNIQUE (catalog_snapshot_id, normalized_sha256),
  CHECK (extent IS NULL OR (NOT ST_IsEmpty(extent) AND ST_IsValid(extent)))
);

CREATE TABLE rockdev.dgt_collection_policies (
  id uuid PRIMARY KEY,
  mutation_id uuid NOT NULL,
  collection_key text NOT NULL CHECK (collection_key IN ('MDT_50CM', 'ORTOS_2025')),
  provider_collection_id text NOT NULL CHECK (length(provider_collection_id) BETWEEN 1 AND 255),
  provider_catalog_sha256 text NOT NULL CHECK (provider_catalog_sha256 ~ '^[a-f0-9]{64}$'),
  allowed_asset_keys jsonb NOT NULL CHECK (
    jsonb_typeof(allowed_asset_keys) = 'array' AND jsonb_array_length(allowed_asset_keys) BETWEEN 1 AND 32
  ),
  allowed_origins jsonb NOT NULL CHECK (
    jsonb_typeof(allowed_origins) = 'array' AND jsonb_array_length(allowed_origins) BETWEEN 1 AND 16
  ),
  allowed_path_prefixes jsonb NOT NULL CHECK (
    jsonb_typeof(allowed_path_prefixes) = 'array' AND jsonb_array_length(allowed_path_prefixes) BETWEEN 1 AND 32
  ),
  gdal_profile text NOT NULL CHECK (
    gdal_profile IN ('DGT_MDT_50CM_GEOTIFF_V1', 'DGT_ORTOS_2025_GEOTIFF_V1')
  ),
  license_sha256 text NOT NULL CHECK (license_sha256 ~ '^[a-f0-9]{64}$'),
  attribution text NOT NULL CHECK (length(btrim(attribution)) BETWEEN 1 AND 1000),
  agent_image_digest text NOT NULL CHECK (agent_image_digest ~ '^sha256:[a-f0-9]{64}$'),
  policy_document jsonb NOT NULL CHECK (jsonb_typeof(policy_document) = 'object'),
  policy_sha256 text NOT NULL UNIQUE CHECK (policy_sha256 ~ '^[a-f0-9]{64}$'),
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  approved_by uuid NOT NULL,
  approved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (collection_key, policy_sha256),
  UNIQUE (approved_by, mutation_id)
);

ALTER TABLE rockdev.dgt_collection_snapshots
ADD CONSTRAINT dgt_collection_snapshot_policy_fk
FOREIGN KEY (matched_policy_id) REFERENCES rockdev.dgt_collection_policies(id) ON DELETE RESTRICT;

CREATE TABLE rockdev.dgt_credential_validation_evidence (
  id uuid PRIMARY KEY,
  mutation_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  credential_version bigint NOT NULL CHECK (credential_version > 0),
  result text NOT NULL CHECK (result IN (
    'VALID', 'INVALID', 'MFA_REQUIRED', 'CAPTCHA_REQUIRED', 'CONSENT_REQUIRED', 'PROVIDER_DRIFT'
  )),
  evidence_sha256 text NOT NULL CHECK (evidence_sha256 ~ '^[a-f0-9]{64}$'),
  checked_at timestamptz NOT NULL,
  UNIQUE (actor_user_id, mutation_id)
);

CREATE TABLE rockdev.dgt_reviewed_mainland_boundaries (
  id uuid PRIMARY KEY,
  mutation_id uuid NOT NULL,
  boundary geometry(MultiPolygon, 4326) NOT NULL,
  source_sha256 text NOT NULL UNIQUE CHECK (source_sha256 ~ '^[a-f0-9]{64}$'),
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  reviewed_by uuid NOT NULL,
  reviewed_at timestamptz NOT NULL,
  UNIQUE (reviewed_by, mutation_id),
  CHECK (ST_IsValid(boundary) AND NOT ST_IsEmpty(boundary))
);

CREATE TABLE rockdev.dgt_credential_validation_requests (
  id uuid PRIMARY KEY,
  mutation_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (actor_user_id, mutation_id)
);

CREATE TABLE rockdev.dgt_acquisition_preview_requests (
  id uuid PRIMARY KEY,
  mutation_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  geometry geometry(Polygon, 4326) NOT NULL,
  collection_keys jsonb NOT NULL CHECK (
    jsonb_typeof(collection_keys) = 'array' AND jsonb_array_length(collection_keys) BETWEEN 1 AND 8
  ),
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (actor_user_id, mutation_id),
  CHECK (ST_IsValid(geometry) AND NOT ST_IsEmpty(geometry)),
  CHECK (ST_NumInteriorRings(geometry) = 0),
  CHECK (ST_NPoints(ST_ExteriorRing(geometry)) BETWEEN 4 AND 500)
);
CREATE INDEX rockdev_dgt_preview_requests_geometry_idx
ON rockdev.dgt_acquisition_preview_requests USING gist (geometry);

CREATE TABLE rockdev.dgt_acquisition_previews (
  id uuid PRIMARY KEY REFERENCES rockdev.dgt_acquisition_preview_requests(id) ON DELETE RESTRICT,
  mutation_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  geometry geometry(Polygon, 4326) NOT NULL,
  polygon_area_square_metres double precision NOT NULL CHECK (
    polygon_area_square_metres > 0 AND polygon_area_square_metres <= 1000000000
  ),
  envelope_area_square_metres double precision NOT NULL CHECK (
    envelope_area_square_metres > 0 AND envelope_area_square_metres <= 1000000000
  ),
  collection_keys jsonb NOT NULL CHECK (
    jsonb_typeof(collection_keys) = 'array'
    AND jsonb_array_length(collection_keys) BETWEEN 1 AND 8
  ),
  catalog_snapshot_id uuid NOT NULL REFERENCES rockdev.dgt_catalog_snapshots(id) ON DELETE RESTRICT,
  catalog_sha256 text NOT NULL CHECK (catalog_sha256 ~ '^[a-f0-9]{64}$'),
  policy_set_sha256 text NOT NULL CHECK (policy_set_sha256 ~ '^[a-f0-9]{64}$'),
  inventory_sha256 text NOT NULL UNIQUE CHECK (inventory_sha256 ~ '^[a-f0-9]{64}$'),
  estimated_bytes bigint NOT NULL CHECK (estimated_bytes BETWEEN 0 AND 137438953472),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  UNIQUE (actor_user_id, mutation_id),
  CHECK (ST_IsValid(geometry) AND NOT ST_IsEmpty(geometry)),
  CHECK (ST_NumInteriorRings(geometry) = 0),
  CHECK (ST_NPoints(ST_ExteriorRing(geometry)) BETWEEN 4 AND 500),
  CHECK (expires_at = created_at + interval '60 minutes')
);
CREATE INDEX rockdev_dgt_previews_geometry_idx
ON rockdev.dgt_acquisition_previews USING gist (geometry);

CREATE TABLE rockdev.dgt_acquisition_inventory (
  preview_id uuid NOT NULL REFERENCES rockdev.dgt_acquisition_previews(id) ON DELETE RESTRICT,
  ordinal integer NOT NULL CHECK (ordinal BETWEEN 0 AND 4999),
  collection_id text NOT NULL CHECK (length(collection_id) BETWEEN 1 AND 255),
  item_id text NOT NULL CHECK (length(item_id) BETWEEN 1 AND 255),
  footprint geometry(Polygon, 4326) NOT NULL,
  asset_key text NOT NULL CHECK (length(asset_key) BETWEEN 1 AND 255),
  stable_metadata jsonb NOT NULL CHECK (jsonb_typeof(stable_metadata) = 'object'),
  stable_metadata_sha256 text NOT NULL CHECK (stable_metadata_sha256 ~ '^[a-f0-9]{64}$'),
  estimated_bytes bigint NOT NULL CHECK (estimated_bytes BETWEEN 0 AND 68719476736),
  PRIMARY KEY (preview_id, ordinal),
  UNIQUE (preview_id, collection_id, item_id, asset_key),
  CHECK (ST_IsValid(footprint) AND NOT ST_IsEmpty(footprint))
);
CREATE INDEX rockdev_dgt_inventory_footprint_idx
ON rockdev.dgt_acquisition_inventory USING gist (footprint);

CREATE TABLE rockdev.dgt_acquisition_jobs (
  id uuid PRIMARY KEY,
  preview_id uuid NOT NULL UNIQUE REFERENCES rockdev.dgt_acquisition_previews(id) ON DELETE RESTRICT,
  confirmation_mutation_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  inventory_sha256 text NOT NULL CHECK (inventory_sha256 ~ '^[a-f0-9]{64}$'),
  credential_version bigint CHECK (credential_version > 0),
  policy_set_sha256 text NOT NULL CHECK (policy_set_sha256 ~ '^[a-f0-9]{64}$'),
  agent_image_digest text NOT NULL CHECK (agent_image_digest ~ '^sha256:[a-f0-9]{64}$'),
  queued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (actor_user_id, confirmation_mutation_id)
);

CREATE TABLE rockdev.dgt_acquisition_job_events (
  id uuid PRIMARY KEY,
  job_id uuid NOT NULL REFERENCES rockdev.dgt_acquisition_jobs(id) ON DELETE RESTRICT,
  state rockdev.dgt_acquisition_job_state NOT NULL,
  item_ordinal integer CHECK (item_ordinal BETWEEN 0 AND 4999),
  evidence_sha256 text NOT NULL CHECK (evidence_sha256 ~ '^[a-f0-9]{64}$'),
  failure_code text CHECK (failure_code ~ '^[a-z0-9][a-z0-9._-]{0,127}$'),
  actor_user_id uuid,
  actor_service text,
  mutation_id uuid,
  request_sha256 text CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((actor_user_id IS NULL) <> (actor_service IS NULL)),
  CHECK (actor_service IS NULL OR actor_service = 'rockdev.dgt.worker'),
  CHECK ((mutation_id IS NULL) = (request_sha256 IS NULL)),
  CHECK (actor_service IS NULL OR mutation_id IS NULL),
  CHECK ((state IN ('FAILED', 'QUARANTINED')) = (failure_code IS NOT NULL))
);
CREATE INDEX rockdev_dgt_job_events_idx
ON rockdev.dgt_acquisition_job_events (job_id, occurred_at DESC, id DESC);
CREATE UNIQUE INDEX rockdev_dgt_job_event_mutation_idx
ON rockdev.dgt_acquisition_job_events (actor_user_id, mutation_id)
WHERE mutation_id IS NOT NULL;

CREATE TABLE rockdev.dgt_acquisition_claims (
  id uuid PRIMARY KEY,
  job_id uuid NOT NULL REFERENCES rockdev.dgt_acquisition_jobs(id) ON DELETE RESTRICT,
  worker_instance_id uuid NOT NULL,
  claimed_at timestamptz NOT NULL,
  lease_expires_at timestamptz NOT NULL,
  claim_sha256 text NOT NULL UNIQUE CHECK (claim_sha256 ~ '^[a-f0-9]{64}$'),
  CHECK (lease_expires_at > claimed_at),
  UNIQUE (job_id, claimed_at)
);

-- Long downloads renew their worker lease through immutable evidence rather
-- than mutating the original claim.  An effective lease is the later of the
-- claim expiry and the most recent heartbeat expiry.
CREATE TABLE rockdev.dgt_acquisition_claim_heartbeats (
  id uuid PRIMARY KEY,
  claim_id uuid NOT NULL REFERENCES rockdev.dgt_acquisition_claims(id) ON DELETE RESTRICT,
  job_id uuid NOT NULL REFERENCES rockdev.dgt_acquisition_jobs(id) ON DELETE RESTRICT,
  worker_instance_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL,
  lease_expires_at timestamptz NOT NULL,
  evidence_sha256 text NOT NULL UNIQUE CHECK (evidence_sha256 ~ '^[a-f0-9]{64}$'),
  CHECK (lease_expires_at > occurred_at),
  UNIQUE (claim_id, occurred_at)
);
CREATE INDEX rockdev_dgt_claim_heartbeats_latest_idx
ON rockdev.dgt_acquisition_claim_heartbeats (claim_id, lease_expires_at DESC, id DESC);

CREATE TABLE rockdev.dgt_acquisition_credential_bindings (
  id uuid PRIMARY KEY,
  job_id uuid NOT NULL UNIQUE REFERENCES rockdev.dgt_acquisition_jobs(id) ON DELETE RESTRICT,
  claim_id uuid NOT NULL UNIQUE REFERENCES rockdev.dgt_acquisition_claims(id) ON DELETE RESTRICT,
  credential_version bigint NOT NULL CHECK (credential_version > 0),
  bound_at timestamptz NOT NULL,
  binding_sha256 text NOT NULL UNIQUE CHECK (binding_sha256 ~ '^[a-f0-9]{64}$')
);

CREATE TABLE rockdev.dgt_acquisition_item_validation_evidence (
  id uuid PRIMARY KEY,
  job_id uuid NOT NULL REFERENCES rockdev.dgt_acquisition_jobs(id) ON DELETE RESTRICT,
  item_ordinal integer NOT NULL CHECK (item_ordinal BETWEEN 0 AND 4999),
  refreshed_metadata_sha256 text NOT NULL CHECK (refreshed_metadata_sha256 ~ '^[a-f0-9]{64}$'),
  validator_kind text NOT NULL CHECK (validator_kind IN ('ETAG', 'LAST_MODIFIED')),
  validator_sha256 text NOT NULL CHECK (validator_sha256 ~ '^[a-f0-9]{64}$'),
  gdal_profile text NOT NULL CHECK (
    gdal_profile IN ('DGT_MDT_50CM_GEOTIFF_V1', 'DGT_ORTOS_2025_GEOTIFF_V1')
  ),
  gdal_evidence_sha256 text NOT NULL CHECK (gdal_evidence_sha256 ~ '^[a-f0-9]{64}$'),
  byte_size bigint NOT NULL CHECK (byte_size BETWEEN 1 AND 68719476736),
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
  validation_sha256 text NOT NULL UNIQUE CHECK (validation_sha256 ~ '^[a-f0-9]{64}$'),
  validated_at timestamptz NOT NULL,
  UNIQUE (job_id, item_ordinal)
);

CREATE TABLE rockdev.dgt_acquisition_publication_intents (
  id uuid PRIMARY KEY,
  job_id uuid NOT NULL REFERENCES rockdev.dgt_acquisition_jobs(id) ON DELETE RESTRICT,
  item_ordinal integer NOT NULL CHECK (item_ordinal BETWEEN 0 AND 4999),
  validation_evidence_id uuid NOT NULL UNIQUE
    REFERENCES rockdev.dgt_acquisition_item_validation_evidence(id) ON DELETE RESTRICT,
  object_key text NOT NULL CHECK (object_key ~ '^sha256/[a-f0-9]{2}/[a-f0-9]{64}$'),
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
  byte_size bigint NOT NULL CHECK (byte_size BETWEEN 1 AND 68719476736),
  intent_sha256 text NOT NULL UNIQUE CHECK (intent_sha256 ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (job_id, item_ordinal)
);

CREATE TABLE rockdev.dgt_acquisition_receipts (
  id uuid PRIMARY KEY,
  job_id uuid NOT NULL UNIQUE REFERENCES rockdev.dgt_acquisition_jobs(id) ON DELETE RESTRICT,
  schema_version integer NOT NULL CHECK (schema_version = 2),
  contract text NOT NULL CHECK (contract = 'topomare.rockdev.dgt-cdd-acquisition.v2'),
  receipt jsonb NOT NULL CHECK (jsonb_typeof(receipt) = 'object'),
  receipt_sha256 text NOT NULL UNIQUE CHECK (receipt_sha256 ~ '^[a-f0-9]{64}$'),
  total_bytes bigint NOT NULL CHECK (total_bytes BETWEEN 1 AND 137438953472),
  completed_at timestamptz NOT NULL
);

CREATE TABLE rockdev.dgt_acquisition_source_bindings (
  id uuid PRIMARY KEY,
  receipt_id uuid NOT NULL REFERENCES rockdev.dgt_acquisition_receipts(id) ON DELETE RESTRICT,
  publication_intent_id uuid NOT NULL UNIQUE
    REFERENCES rockdev.dgt_acquisition_publication_intents(id) ON DELETE RESTRICT,
  source_release_id uuid NOT NULL,
  bound_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (receipt_id, source_release_id)
);

CREATE TABLE rockdev.dgt_acquisition_outbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id uuid NOT NULL UNIQUE,
  aggregate_id uuid NOT NULL,
  event_kind text NOT NULL CHECK (event_kind ~ '^dgt\.[a-z0-9._-]+$'),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE rockdev.dgt_acquisition_retention_ledger (
  id uuid PRIMARY KEY,
  job_id uuid NOT NULL REFERENCES rockdev.dgt_acquisition_jobs(id) ON DELETE RESTRICT,
  item_ordinal integer CHECK (item_ordinal BETWEEN 0 AND 4999),
  action text NOT NULL CHECK (action IN ('STAGING_RETAINED', 'PURGE_REQUESTED', 'PURGE_ACKNOWLEDGED')),
  object_key_sha256 text NOT NULL CHECK (object_key_sha256 ~ '^[a-f0-9]{64}$'),
  reason_code text NOT NULL CHECK (reason_code ~ '^[a-z0-9][a-z0-9._-]{0,127}$'),
  eligible_at timestamptz NOT NULL,
  acknowledged_at timestamptz,
  evidence_sha256 text NOT NULL UNIQUE CHECK (evidence_sha256 ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((action = 'PURGE_ACKNOWLEDGED') = (acknowledged_at IS NOT NULL))
);
CREATE UNIQUE INDEX rockdev_dgt_retention_transition_unique
ON rockdev.dgt_acquisition_retention_ledger (
  job_id, item_ordinal, action, object_key_sha256, reason_code
) NULLS NOT DISTINCT;

DO $immutable_triggers$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'dgt_catalog_snapshots',
    'dgt_collection_snapshots',
    'dgt_collection_policies',
    'dgt_reviewed_mainland_boundaries',
    'dgt_credential_validation_requests',
    'dgt_credential_validation_evidence',
    'dgt_acquisition_preview_requests',
    'dgt_acquisition_previews',
    'dgt_acquisition_inventory',
    'dgt_acquisition_jobs',
    'dgt_acquisition_job_events',
    'dgt_acquisition_claims', 'dgt_acquisition_claim_heartbeats',
    'dgt_acquisition_credential_bindings',
    'dgt_acquisition_item_validation_evidence',
    'dgt_acquisition_publication_intents',
    'dgt_acquisition_receipts',
    'dgt_acquisition_source_bindings',
    'dgt_acquisition_outbox',
    'dgt_acquisition_retention_ledger'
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
      rockdev.dgt_collection_policies,
      rockdev.dgt_reviewed_mainland_boundaries
    TO rockdev_api;
    GRANT SELECT ON TABLE
      rockdev.dgt_catalog_snapshots,
      rockdev.dgt_collection_snapshots,
      rockdev.dgt_acquisition_claims,
      rockdev.dgt_acquisition_claim_heartbeats,
      rockdev.dgt_acquisition_credential_bindings,
      rockdev.dgt_acquisition_item_validation_evidence,
      rockdev.dgt_acquisition_publication_intents,
      rockdev.dgt_acquisition_retention_ledger
    TO rockdev_api;
    GRANT SELECT, INSERT ON TABLE
      rockdev.dgt_credential_validation_evidence,
      rockdev.dgt_credential_validation_requests,
      rockdev.dgt_acquisition_preview_requests,
      rockdev.dgt_acquisition_previews,
      rockdev.dgt_acquisition_inventory,
      rockdev.dgt_acquisition_jobs,
      rockdev.dgt_acquisition_job_events,
      rockdev.dgt_acquisition_claim_heartbeats,
      rockdev.dgt_acquisition_credential_bindings,
      rockdev.dgt_acquisition_item_validation_evidence,
      rockdev.dgt_acquisition_publication_intents,
      rockdev.dgt_acquisition_receipts,
      rockdev.dgt_acquisition_source_bindings,
      rockdev.dgt_acquisition_outbox,
      rockdev.dgt_acquisition_retention_ledger
    TO rockdev_api;
    GRANT USAGE, SELECT ON SEQUENCE rockdev.dgt_acquisition_outbox_id_seq TO rockdev_api;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_dgt_worker') THEN
    GRANT USAGE ON SCHEMA rockdev TO rockdev_dgt_worker;
    GRANT SELECT ON TABLE
      rockdev.dgt_collection_policies,
      rockdev.dgt_reviewed_mainland_boundaries,
      rockdev.dgt_credential_validation_requests,
      rockdev.dgt_acquisition_preview_requests,
      rockdev.dgt_acquisition_previews,
      rockdev.dgt_acquisition_inventory,
      rockdev.dgt_acquisition_jobs,
      rockdev.dgt_acquisition_job_events,
      rockdev.dgt_acquisition_claims,
      rockdev.dgt_acquisition_claim_heartbeats,
      rockdev.dgt_acquisition_credential_bindings,
      rockdev.dgt_acquisition_item_validation_evidence,
      rockdev.dgt_acquisition_publication_intents,
      rockdev.dgt_acquisition_receipts,
      rockdev.dgt_acquisition_retention_ledger
    TO rockdev_dgt_worker;
    GRANT INSERT ON TABLE
      rockdev.dgt_catalog_snapshots,
      rockdev.dgt_collection_snapshots,
      rockdev.dgt_credential_validation_evidence,
      rockdev.dgt_acquisition_previews,
      rockdev.dgt_acquisition_inventory,
      rockdev.dgt_acquisition_job_events,
      rockdev.dgt_acquisition_claims,
      rockdev.dgt_acquisition_claim_heartbeats,
      rockdev.dgt_acquisition_credential_bindings,
      rockdev.dgt_acquisition_item_validation_evidence,
      rockdev.dgt_acquisition_publication_intents,
      rockdev.dgt_acquisition_receipts,
      rockdev.dgt_acquisition_retention_ledger
    TO rockdev_dgt_worker;
  END IF;
END;
$conditional_grants$;
