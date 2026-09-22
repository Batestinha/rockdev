-- Topos are live, revisioned drawings over immutable protected photos. Legacy
-- export/freeze rows remain evidence but no longer define current lifecycle.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM rockdev.topo_lines
    WHERE state='ACTIVE' AND (description IS NULL OR btrim(description)='')
  ) THEN
    RAISE EXCEPTION 'active topo problems require a description before the topo-v2 migration';
  END IF;
  IF EXISTS (
    SELECT 1 FROM rockdev.topo_lines
    WHERE state='ACTIVE' AND (
      drawpile_layer_id IS NULL OR pending_rename_id IS NOT NULL OR label<>stable_code
    )
  ) THEN
    RAISE EXCEPTION 'active topo problem layers must be provisioned, retitled to their stable code, and free of pending renames before the topo-v2 migration';
  END IF;
END;
$$;

-- Layer titles are immutable machine identities from this cutover onward.
-- Keep the historical function signature for retained guards and receipts,
-- but remove mutable presentation labels from its runtime result.
CREATE OR REPLACE FUNCTION rockdev.drawpile_route_layer_name(
  target_stable_code text,
  target_label text
) RETURNS text
LANGUAGE plpgsql
IMMUTABLE
STRICT
SET search_path=pg_catalog
AS $$
BEGIN
  IF target_stable_code !~ '^R[0-9]{3,}$' OR char_length(target_stable_code)>24
     OR char_length(btrim(target_label)) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'invalid Drawpile route-layer naming input';
  END IF;
  RETURN target_stable_code;
END;
$$;

ALTER TABLE rockdev.topo_lines
  ALTER COLUMN problem_name DROP NOT NULL,
  ADD COLUMN archived_at timestamptz,
  ADD COLUMN archived_by uuid,
  ADD COLUMN archive_reason text,
  ADD COLUMN lifecycle_revision bigint NOT NULL DEFAULT 1 CHECK (lifecycle_revision BETWEEN 1 AND 9007199254740991),
  ADD COLUMN archived_by_topo boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT rockdev_topo_line_optional_problem_name CHECK (
    problem_name IS NULL OR length(btrim(problem_name)) BETWEEN 1 AND 240
  ),
  ADD CONSTRAINT rockdev_topo_line_description_required CHECK (
    state<>'ACTIVE' OR length(btrim(description)) BETWEEN 1 AND 10000
  ),
  ADD CONSTRAINT rockdev_topo_line_archive_shape CHECK (
    (archived_at IS NULL AND archived_by IS NULL AND archive_reason IS NULL AND NOT archived_by_topo)
    OR
    (archived_at IS NOT NULL AND archived_by IS NOT NULL AND length(btrim(archive_reason)) BETWEEN 1 AND 2000)
  );

-- The original automatically named constraint made problem names mandatory.
ALTER TABLE rockdev.topo_lines DROP CONSTRAINT IF EXISTS topo_lines_problem_name_check;

-- Stable-code retitling is an online Drawpile rollout step because the native
-- receipt must precede the database title. The preflight above proves it is
-- complete; retained rename jobs and receipts remain historical evidence.

ALTER TABLE rockdev.drawing_documents
  ADD COLUMN archive_reason text,
  ADD COLUMN archived_by uuid,
  ADD COLUMN pre_archive_state rockdev.drawing_state,
  ADD COLUMN lifecycle_revision bigint NOT NULL DEFAULT 1 CHECK (lifecycle_revision BETWEEN 1 AND 9007199254740991),
  ADD COLUMN restored_at timestamptz,
  ADD COLUMN latest_verified_revision_id uuid;

UPDATE rockdev.drawing_documents
SET archived_by=started_by,
    archive_reason='Retained archive predating the revisioned topo lifecycle',
    pre_archive_state='ACTIVE'
WHERE state='ARCHIVED';

ALTER TABLE rockdev.drawing_documents
  ADD CONSTRAINT rockdev_drawing_archive_shape CHECK (
    (state<>'ARCHIVED' AND archived_by IS NULL AND archive_reason IS NULL AND pre_archive_state IS NULL)
    OR
    (state='ARCHIVED' AND archived_at IS NOT NULL AND archived_by IS NOT NULL
      AND length(btrim(archive_reason)) BETWEEN 1 AND 2000
      AND pre_archive_state IN ('PENDING_PROVISION','ACTIVE','FAILED'))
  );

CREATE TABLE rockdev.drawing_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  drawing_document_id uuid NOT NULL REFERENCES rockdev.drawing_documents(id) ON DELETE RESTRICT,
  revision_number bigint NOT NULL CHECK (revision_number BETWEEN 1 AND 9007199254740991),
  cut_session_ulid text NOT NULL CHECK (cut_session_ulid ~ '^[0-7][0-9a-hjkmnp-tv-z]{25}$'),
  cut_reset_start_id rockdev.drawpile_history_counter NOT NULL,
  cut_history_position rockdev.drawpile_history_counter NOT NULL,
  recording_prefix_sha256 text NOT NULL CHECK (recording_prefix_sha256 ~ '^[a-f0-9]{64}$'),
  snapshot_sha256 text NOT NULL CHECK (snapshot_sha256 ~ '^[a-f0-9]{64}$'),
  active_line_mapping jsonb NOT NULL CHECK (jsonb_typeof(active_line_mapping)='array'),
  metadata_revision bigint NOT NULL CHECK (metadata_revision BETWEEN 1 AND 9007199254740991),
  rendered_object_key text NOT NULL CHECK (length(rendered_object_key) BETWEEN 1 AND 1000),
  rendered_png_sha256 text NOT NULL CHECK (rendered_png_sha256 ~ '^[a-f0-9]{64}$'),
  rendered_png_byte_size bigint NOT NULL CHECK (rendered_png_byte_size>0),
  verification_result jsonb NOT NULL CHECK (jsonb_typeof(verification_result)='object'),
  verified boolean NOT NULL,
  requested_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  verified_at timestamptz,
  UNIQUE(drawing_document_id,revision_number),
  UNIQUE(drawing_document_id,cut_session_ulid,cut_reset_start_id,cut_history_position,snapshot_sha256),
  UNIQUE(rendered_object_key),
  CHECK ((verified AND verified_at IS NOT NULL) OR (NOT verified AND verified_at IS NULL))
);

CREATE TRIGGER rockdev_drawing_revisions_immutable
BEFORE UPDATE OR DELETE ON rockdev.drawing_revisions
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER rockdev_drawing_revisions_no_truncate
BEFORE TRUNCATE ON rockdev.drawing_revisions
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();

ALTER TABLE rockdev.drawing_documents
  ADD CONSTRAINT rockdev_drawing_latest_verified_revision_fk
  FOREIGN KEY(latest_verified_revision_id) REFERENCES rockdev.drawing_revisions(id) ON DELETE RESTRICT;

CREATE FUNCTION rockdev.guard_latest_verified_revision() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.latest_verified_revision_id IS DISTINCT FROM OLD.latest_verified_revision_id
     AND NEW.latest_verified_revision_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM rockdev.drawing_revisions revision
       WHERE revision.id=NEW.latest_verified_revision_id
         AND revision.drawing_document_id=NEW.id AND revision.verified
     ) THEN
    RAISE EXCEPTION 'latest drawing revision must be a verified revision of this drawing';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER rockdev_latest_verified_revision_guard
BEFORE UPDATE OF latest_verified_revision_id ON rockdev.drawing_documents
FOR EACH ROW EXECUTE FUNCTION rockdev.guard_latest_verified_revision();

-- Re-express already verified legacy PNGs as initial live revisions. The old
-- bundle and artifact rows remain their immutable source evidence.
WITH verified AS (
  SELECT DISTINCT ON (job.drawing_document_id)
    job.drawing_document_id,job.requested_at,bundle.id bundle_id,bundle.cut_session_ulid,
    bundle.cut_reset_start_id,bundle.cut_history_position,bundle.raw_recording_seal_sha256,
    artifact.object_key,artifact.sha256,artifact.byte_size,bundle.verified_at,
    jsonb_build_object(
      'legacyExportBundleId',bundle.id,
      'manifestSha256',bundle.manifest_sha256,
      'verificationSignature',bundle.verification_signature,
      'verifierServiceId',bundle.verifier_service_id,
      'verifierKeyId',bundle.verifier_key_id
    ) verification_receipt,
    coalesce((SELECT max(line.metadata_revision) FROM rockdev.topo_lines line
      WHERE line.drawing_document_id=job.drawing_document_id),1) metadata_revision,
    coalesce((SELECT jsonb_agg(jsonb_build_object(
      'problemId',mapping.line_id,'stableCode',line.stable_code,
      'semanticLayerId',mapping.semantic_layer_id,'drawpileLayerId',mapping.drawpile_layer_id
    ) ORDER BY line.stable_code)
      FROM rockdev.drawing_export_line_mappings mapping
      JOIN rockdev.topo_lines line ON line.id=mapping.line_id
      WHERE mapping.bundle_id=bundle.id),'[]'::jsonb) line_mapping
  FROM rockdev.drawing_export_jobs job
  JOIN rockdev.drawing_export_bundles bundle ON bundle.export_job_id=job.id
  JOIN rockdev.drawing_export_artifacts artifact ON artifact.bundle_id=bundle.id AND artifact.kind='PNG'
  WHERE job.state='SUCCEEDED'
  ORDER BY job.drawing_document_id,job.requested_at DESC,job.id DESC
), inserted AS (
  INSERT INTO rockdev.drawing_revisions(
    drawing_document_id,revision_number,cut_session_ulid,cut_reset_start_id,cut_history_position,
    recording_prefix_sha256,snapshot_sha256,active_line_mapping,metadata_revision,rendered_object_key,
    rendered_png_sha256,rendered_png_byte_size,verification_result,verified,requested_at,verified_at
  )
  SELECT drawing_document_id,1,lower(cut_session_ulid),cut_reset_start_id,cut_history_position,
    raw_recording_seal_sha256,encode(digest(jsonb_build_object(
      'legacyExportBundleId',bundle_id,'lineMapping',line_mapping)::text,'sha256'),'hex'),
    line_mapping,metadata_revision,object_key,sha256,byte_size,
    verification_receipt,true,requested_at,verified_at
  FROM verified
  ON CONFLICT(drawing_document_id,revision_number) DO NOTHING
  RETURNING id,drawing_document_id
)
UPDATE rockdev.drawing_documents document
SET latest_verified_revision_id=inserted.id
FROM inserted WHERE document.id=inserted.drawing_document_id;

-- A short transaction captures and reserves an immutable reconciliation
-- snapshot. Native checkpointing, replay, verification, rendering and upload
-- happen after that transaction commits; a worker restart reuses this exact
-- request and idempotency key instead of recapturing mutable state.
CREATE TABLE rockdev.drawing_revision_attempts (
  outbox_id bigint PRIMARY KEY REFERENCES rockdev.outbox(id) ON DELETE RESTRICT,
  drawing_document_id uuid NOT NULL REFERENCES rockdev.drawing_documents(id) ON DELETE RESTRICT,
  claim_token uuid NOT NULL,
  reserved_revision_number bigint NOT NULL CHECK (reserved_revision_number BETWEEN 1 AND 9007199254740991),
  request_snapshot jsonb NOT NULL CHECK (jsonb_typeof(request_snapshot)='object'),
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  state text NOT NULL CHECK (state IN ('PROCESSING','FAILED','SUCCEEDED')),
  lease_expires_at timestamptz NOT NULL,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(drawing_document_id,reserved_revision_number),
  CHECK ((state='FAILED')=(last_error IS NOT NULL))
);
CREATE INDEX rockdev_drawing_revision_attempt_claim_idx
  ON rockdev.drawing_revision_attempts(state,lease_expires_at,outbox_id);

CREATE TABLE rockdev.topo_editor_launches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id uuid NOT NULL,
  actor_display_name text NOT NULL CHECK (length(btrim(actor_display_name)) BETWEEN 1 AND 240),
  drawing_document_id uuid NOT NULL REFERENCES rockdev.drawing_documents(id) ON DELETE RESTRICT,
  topo_line_id uuid NOT NULL REFERENCES rockdev.topo_lines(id) ON DELETE RESTRICT,
  mutation_id uuid NOT NULL,
  token_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  allowed_operation text NOT NULL CHECK (allowed_operation='ROUTE_GESTURE_V1'),
  preset jsonb NOT NULL CHECK (jsonb_typeof(preset)='object'),
  issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  cancelled_at timestamptz,
  UNIQUE(actor_user_id,mutation_id),
  CHECK (expires_at>issued_at AND expires_at<=issued_at+interval '2 minutes'),
  CHECK (consumed_at IS NULL OR cancelled_at IS NULL)
);

CREATE TABLE rockdev.topo_editor_leases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  launch_id uuid NOT NULL UNIQUE REFERENCES rockdev.topo_editor_launches(id) ON DELETE RESTRICT,
  drawing_document_id uuid NOT NULL REFERENCES rockdev.drawing_documents(id) ON DELETE RESTRICT,
  topo_line_id uuid NOT NULL REFERENCES rockdev.topo_lines(id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL,
  actor_display_name text NOT NULL CHECK (length(btrim(actor_display_name)) BETWEEN 1 AND 240),
  websocket_connection_id text CHECK (websocket_connection_id IS NULL OR length(websocket_connection_id) BETWEEN 1 AND 255),
  acquired_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  connected_at timestamptz,
  disconnected_at timestamptz,
  done_requested_at timestamptz,
  last_activity_at timestamptz,
  activity_sequence bigint NOT NULL DEFAULT 0 CHECK (activity_sequence>=0),
  watchdog_expires_at timestamptz,
  released_at timestamptz,
  release_reason text CHECK (release_reason IS NULL OR release_reason IN ('DONE','DISCONNECT','WATCHDOG','EXPIRED','CANCELLED')),
  CHECK ((released_at IS NULL)=(release_reason IS NULL))
);
CREATE UNIQUE INDEX rockdev_topo_editor_one_active_line
  ON rockdev.topo_editor_leases(topo_line_id) WHERE released_at IS NULL;
CREATE UNIQUE INDEX rockdev_topo_editor_one_active_socket
  ON rockdev.topo_editor_leases(websocket_connection_id)
  WHERE websocket_connection_id IS NOT NULL AND released_at IS NULL;

CREATE TABLE rockdev.topo_lifecycle_mutations (
  actor_user_id uuid NOT NULL,
  mutation_id uuid NOT NULL,
  target_kind text NOT NULL CHECK (target_kind IN ('PROBLEM','TOPO')),
  target_id uuid NOT NULL,
  operation text NOT NULL CHECK (operation IN ('ARCHIVE','RESTORE')),
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  response_snapshot jsonb NOT NULL CHECK (jsonb_typeof(response_snapshot)='object'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(actor_user_id,mutation_id)
);
CREATE TRIGGER rockdev_topo_lifecycle_mutations_immutable
BEFORE UPDATE OR DELETE ON rockdev.topo_lifecycle_mutations
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE TABLE rockdev.managed_catalog_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  drawing_document_id uuid NOT NULL UNIQUE REFERENCES rockdev.drawing_documents(id) ON DELETE RESTRICT,
  catalog_link_id uuid NOT NULL UNIQUE,
  accepted_proposal_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('ACTIVE','PAUSED_CONFLICT','DISCONNECTED')),
  boulder_catalog_entity_id uuid NOT NULL,
  catalog_topo_entity_id uuid NOT NULL,
  catalog_topo_version bigint NOT NULL CHECK (catalog_topo_version>0),
  visibility text NOT NULL CHECK (visibility IN ('PRIVATE','MEMBERS','PUBLIC')),
  accepted_by_curator_id uuid NOT NULL,
  accepted_at timestamptz NOT NULL,
  disconnected_by_curator_id uuid,
  disconnected_at timestamptz,
  conflict_detail jsonb,
  CHECK ((state='DISCONNECTED')=(disconnected_at IS NOT NULL)),
  CHECK ((state='PAUSED_CONFLICT')=(conflict_detail IS NOT NULL))
);

CREATE TABLE rockdev.managed_catalog_problem_mappings (
  managed_link_id uuid NOT NULL REFERENCES rockdev.managed_catalog_links(id) ON DELETE RESTRICT,
  topo_line_id uuid NOT NULL REFERENCES rockdev.topo_lines(id) ON DELETE RESTRICT,
  stable_code text NOT NULL CHECK (stable_code ~ '^R[0-9]{3,}$'),
  catalog_problem_entity_id uuid NOT NULL,
  catalog_version bigint NOT NULL CHECK (catalog_version>0),
  catalog_state text NOT NULL DEFAULT 'PUBLISHED' CHECK (catalog_state IN ('PUBLISHED','RETIRED')),
  last_metadata_revision bigint NOT NULL CHECK (last_metadata_revision BETWEEN 1 AND 9007199254740991),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(managed_link_id,topo_line_id),
  UNIQUE(managed_link_id,catalog_problem_entity_id),
  UNIQUE(managed_link_id,stable_code)
);

CREATE TABLE rockdev.managed_catalog_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  managed_link_id uuid NOT NULL REFERENCES rockdev.managed_catalog_links(id) ON DELETE RESTRICT,
  event_type text NOT NULL CHECK (event_type IN (
    'ACCEPTED','REVISION_QUEUED','REVISION_APPLIED','CONFLICT','DISCONNECTED'
  )),
  idempotency_key text NOT NULL UNIQUE CHECK (length(idempotency_key) BETWEEN 1 AND 255),
  detail jsonb NOT NULL CHECK (jsonb_typeof(detail)='object'),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER rockdev_managed_catalog_events_immutable
BEFORE UPDATE OR DELETE ON rockdev.managed_catalog_events
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();

-- Freeze the complete outbound request before the first network attempt.
-- Every retry for an idempotency key therefore sends identical bytes even if
-- local metadata or Catalog mappings advance while delivery is pending.
CREATE TABLE rockdev.managed_catalog_requests (
  outbox_id bigint PRIMARY KEY REFERENCES rockdev.outbox(id) ON DELETE RESTRICT,
  managed_link_id uuid NOT NULL REFERENCES rockdev.managed_catalog_links(id) ON DELETE RESTRICT,
  idempotency_key text NOT NULL UNIQUE CHECK (length(idempotency_key) BETWEEN 1 AND 255),
  request_payload jsonb NOT NULL CHECK (jsonb_typeof(request_payload)='object'),
  request_sha256 text NOT NULL CHECK (
    request_sha256 ~ '^[a-f0-9]{64}$'
    AND request_sha256=rockdev.canonical_json_sha256(request_payload)),
  frozen_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER rockdev_managed_catalog_requests_immutable
BEFORE UPDATE OR DELETE ON rockdev.managed_catalog_requests
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE INDEX rockdev_topo_problem_browse_search_idx ON rockdev.topo_lines
  USING gin (to_tsvector('simple',coalesce(problem_name,'')||' '||stable_code||' '||description));
CREATE INDEX rockdev_topo_problem_archive_idx ON rockdev.topo_lines(drawing_document_id,archived_at,stable_code);
CREATE INDEX rockdev_drawing_archive_idx ON rockdev.drawing_documents(archived_at,photo_id);

-- Preserve the deployed implementation as evidence, but stop using photo
-- "freeze" as a lifecycle transition. The original insert-time guard still
-- runs inside the retained function; this wrapper immediately restores the
-- legacy flag before the transaction becomes visible.
CREATE OR REPLACE FUNCTION rockdev.prevent_protected_photo_ownership_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.submission_id <> OLD.submission_id
     OR NEW.blob_id <> OLD.blob_id
     OR NEW.canonical_pixel_sha256 <> OLD.canonical_pixel_sha256
     OR NEW.pixel_decoder_sha256 <> OLD.pixel_decoder_sha256
     OR NEW.canonical_pixel_encoding <> OLD.canonical_pixel_encoding
     OR NEW.uploader_user_id <> OLD.uploader_user_id
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'protected photo ownership fields cannot be changed';
  END IF;
  IF OLD.deleted_at IS NOT NULL AND (
    NEW.deleted_at IS DISTINCT FROM OLD.deleted_at
    OR NEW.deleted_by IS DISTINCT FROM OLD.deleted_by
    OR NEW.deletion_reason IS DISTINCT FROM OLD.deletion_reason
  ) THEN
    RAISE EXCEPTION 'protected photo deletion record cannot be changed';
  END IF;
  RETURN NEW;
END;
$$;

UPDATE rockdev.protected_photos photo
SET freeze_state='AVAILABLE',frozen_at=NULL
WHERE photo.freeze_state='FROZEN'
  AND EXISTS(SELECT 1 FROM rockdev.drawing_documents document WHERE document.photo_id=photo.id);

ALTER FUNCTION rockdev.start_topo(uuid,uuid,text) RENAME TO start_topo_legacy_evidence;
CREATE FUNCTION rockdev.start_topo(target_photo_id uuid,actor_user_id uuid,expected_background_pixel_sha256 text)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE document_id uuid;
BEGIN
  document_id:=rockdev.start_topo_legacy_evidence(target_photo_id,actor_user_id,expected_background_pixel_sha256);
  UPDATE rockdev.protected_photos SET freeze_state='AVAILABLE',frozen_at=NULL WHERE id=target_photo_id;
  RETURN document_id;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.reject_unavailable_topo_work()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target_photo_id uuid;
BEGIN
  IF TG_TABLE_NAME='drawing_documents' THEN target_photo_id:=NEW.photo_id;
  ELSE SELECT document.photo_id INTO target_photo_id FROM rockdev.drawing_documents document
    WHERE document.id=NEW.drawing_document_id;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM rockdev.protected_photos photo
    JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
    JOIN rockdev.boulders boulder ON boulder.id=submission.boulder_id
    JOIN rockdev.media_blobs blob ON blob.id=photo.blob_id
    WHERE photo.id=target_photo_id AND photo.deleted_at IS NULL AND blob.purged_at IS NULL
      AND submission.archived_at IS NULL AND rockdev.lock_current_media_boulder(boulder.id)
  ) THEN RAISE EXCEPTION 'unavailable photo cannot accept topo work'; END IF;
  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT ON rockdev.drawing_revisions,rockdev.topo_editor_launches,rockdev.topo_editor_leases,
      rockdev.managed_catalog_links,rockdev.managed_catalog_problem_mappings,rockdev.managed_catalog_events,
      rockdev.managed_catalog_requests TO rockdev_api;
    GRANT INSERT ON rockdev.managed_catalog_links,rockdev.managed_catalog_problem_mappings,rockdev.managed_catalog_events TO rockdev_api;
    GRANT INSERT ON rockdev.managed_catalog_requests TO rockdev_api;
    GRANT UPDATE(state,catalog_topo_version,disconnected_by_curator_id,disconnected_at,conflict_detail)
      ON rockdev.managed_catalog_links TO rockdev_api;
    GRANT UPDATE(catalog_version,catalog_state,last_metadata_revision)
      ON rockdev.managed_catalog_problem_mappings TO rockdev_api;
    GRANT SELECT,INSERT ON rockdev.topo_lifecycle_mutations,rockdev.topo_editor_launches,rockdev.topo_editor_leases TO rockdev_api;
    GRANT INSERT ON rockdev.drawing_revisions,rockdev.drawing_revision_attempts TO rockdev_api;
    GRANT UPDATE(claim_token,state,lease_expires_at,last_error,updated_at)
      ON rockdev.drawing_revision_attempts TO rockdev_api;
    GRANT UPDATE(delivered_at,attempts,last_error) ON rockdev.outbox TO rockdev_api;
    GRANT UPDATE(archived_at,archived_by,archive_reason,lifecycle_revision,archived_by_topo) ON rockdev.topo_lines TO rockdev_api;
    GRANT UPDATE(state,archived_at,archived_by,archive_reason,pre_archive_state,lifecycle_revision,restored_at,latest_verified_revision_id)
      ON rockdev.drawing_documents TO rockdev_api;
    GRANT UPDATE(consumed_at,cancelled_at) ON rockdev.topo_editor_launches TO rockdev_api;
    GRANT UPDATE(websocket_connection_id,connected_at,disconnected_at,done_requested_at,last_activity_at,
      activity_sequence,watchdog_expires_at,released_at,release_reason)
      ON rockdev.topo_editor_leases TO rockdev_api;
    GRANT EXECUTE ON FUNCTION rockdev.start_topo(uuid,uuid,text) TO rockdev_api;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='rockdev_drawpile_revision_worker') THEN
    GRANT SELECT ON rockdev.outbox,rockdev.drawing_documents,rockdev.drawing_revisions,rockdev.drawing_revision_attempts,
      rockdev.topo_lines,rockdev.topo_editor_leases,rockdev.managed_catalog_links TO rockdev_drawpile_revision_worker;
    GRANT INSERT ON rockdev.drawing_revisions,rockdev.drawing_revision_attempts,rockdev.audit_events,rockdev.outbox TO rockdev_drawpile_revision_worker;
    GRANT UPDATE(claim_token,state,lease_expires_at,last_error,updated_at)
      ON rockdev.drawing_revision_attempts TO rockdev_drawpile_revision_worker;
    GRANT UPDATE(delivered_at,attempts,last_error) ON rockdev.outbox TO rockdev_drawpile_revision_worker;
    GRANT UPDATE(latest_verified_revision_id) ON rockdev.drawing_documents TO rockdev_drawpile_revision_worker;
    GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA rockdev TO rockdev_drawpile_revision_worker;
  END IF;
END;
$$;

-- Workspace v10/sync v7 replaces assignment grants with current projected
-- identities. The field-v5 GeoPackage remains the storage format; v6 is the
-- client reference protocol marker and is normalized before publication.
ALTER TABLE rockdev.offline_sync_batches
  DROP CONSTRAINT rockdev_offline_sync_schema_version_check,
  DROP CONSTRAINT rockdev_offline_submission_state_complete,
  ADD CONSTRAINT rockdev_offline_sync_schema_version_check CHECK (sync_schema_version IN (1,2,3,4,5,6,7)),
  ADD CONSTRAINT rockdev_offline_submission_state_complete CHECK (
    (sync_schema_version=1 AND submission_state='LEGACY' AND submission_attempted_at IS NULL AND cancelled_at IS NULL)
    OR (sync_schema_version IN (2,3,4,5,6,7) AND submission_state='NEVER_ATTEMPTED' AND submission_attempted_at IS NULL AND cancelled_at IS NULL)
    OR (sync_schema_version IN (2,3,4,5,6,7) AND submission_state='SUBMISSION_ATTEMPTED' AND submission_attempted_at IS NOT NULL AND cancelled_at IS NULL)
    OR (sync_schema_version IN (2,3,4,5,6,7) AND submission_state='CANCELLED' AND submission_attempted_at IS NULL AND cancelled_at IS NOT NULL)
  );

CREATE OR REPLACE FUNCTION rockdev.validate_offline_batch_field_version()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE marker text; expected_field text;
BEGIN
  IF NEW.sync_schema_version NOT IN (3,4,5,6,7) THEN RETURN NEW; END IF;
  SELECT field_schema_version INTO marker FROM rockdev.mergin_projects WHERE id=NEW.project_id;
  expected_field:=CASE NEW.sync_schema_version WHEN 7 THEN 'rockdev-field-v6' WHEN 6 THEN 'rockdev-field-v5'
    WHEN 5 THEN 'rockdev-field-v4' WHEN 4 THEN 'rockdev-field-v3' ELSE 'rockdev-field-v2' END;
  IF NEW.payload->>'schemaVersion' IS DISTINCT FROM NEW.sync_schema_version::text
    OR NEW.payload->>'contract' IS DISTINCT FROM 'topomare.rockdev.offline-sync.v'||NEW.sync_schema_version::text
    OR marker IS DISTINCT FROM (CASE NEW.sync_schema_version WHEN 7 THEN 'rockdev-field-v5' ELSE expected_field END)
    OR (NEW.sync_schema_version IN (4,5,6,7) AND NEW.payload->>'fieldSchemaVersion' IS DISTINCT FROM expected_field) THEN
    RAISE EXCEPTION 'offline batch schema is not bound to its immutable field project';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.validate_offline_v3_operation_order()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE creation_ordinal integer; batch_version smallint;
BEGIN
  SELECT sync_schema_version INTO batch_version FROM rockdev.offline_sync_batches WHERE id=NEW.batch_id FOR KEY SHARE;
  IF batch_version NOT IN (3,4,5,6,7) THEN RAISE EXCEPTION 'normalized ordered operations require an offline sync v3-v7 batch'; END IF;
  IF NEW.earlier_creation_operation_id IS NOT NULL OR NEW.parent_creation_operation_id IS NOT NULL THEN
    SELECT ordinal INTO creation_ordinal FROM rockdev.offline_sync_operations_v3
      WHERE batch_id=NEW.batch_id AND operation_id=coalesce(NEW.earlier_creation_operation_id,NEW.parent_creation_operation_id)
        AND operation_kind='PLACE_CREATE';
    IF NOT FOUND OR creation_ordinal>=NEW.ordinal THEN RAISE EXCEPTION 'offline reference must follow its place creation'; END IF;
  END IF;
  IF NEW.payload IS DISTINCT FROM (SELECT payload->'operations'->NEW.ordinal FROM rockdev.offline_sync_batches WHERE id=NEW.batch_id)
    OR NEW.operation_sha256 IS DISTINCT FROM rockdev.canonical_json_sha256(NEW.payload) THEN
    RAISE EXCEPTION 'ordered operation differs from its immutable batch payload';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.protect_offline_sync_batch()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE old_rank integer; new_rank integer;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'offline sync batches are retained and cannot be deleted'; END IF;
  IF OLD.id IS DISTINCT FROM NEW.id OR OLD.actor_user_id IS DISTINCT FROM NEW.actor_user_id
    OR OLD.device_id IS DISTINCT FROM NEW.device_id OR OLD.sequence IS DISTINCT FROM NEW.sequence
    OR OLD.project_id IS DISTINCT FROM NEW.project_id OR OLD.base_project_version IS DISTINCT FROM NEW.base_project_version
    OR OLD.request_sha256 IS DISTINCT FROM NEW.request_sha256 OR OLD.payload IS DISTINCT FROM NEW.payload
    OR OLD.accepted_at IS DISTINCT FROM NEW.accepted_at OR OLD.sync_schema_version IS DISTINCT FROM NEW.sync_schema_version THEN
    RAISE EXCEPTION 'offline sync batch identity and payload are immutable';
  END IF;
  IF OLD.submission_state IN ('LEGACY','SUBMISSION_ATTEMPTED','CANCELLED') AND NEW.submission_state IS DISTINCT FROM OLD.submission_state THEN
    RAISE EXCEPTION 'attempted, cancelled, and legacy offline batches are immutable';
  END IF;
  IF OLD.submission_state='NEVER_ATTEMPTED' AND NEW.submission_state NOT IN ('NEVER_ATTEMPTED','SUBMISSION_ATTEMPTED','CANCELLED') THEN
    RAISE EXCEPTION 'invalid offline submission-state transition';
  END IF;
  old_rank:=array_position(ARRAY['QUEUED','PUBLISHING','MERGIN_COMMITTED','INTAKING','APPLIED']::text[],OLD.stage::text);
  new_rank:=array_position(ARRAY['QUEUED','PUBLISHING','MERGIN_COMMITTED','INTAKING','APPLIED']::text[],NEW.stage::text);
  IF OLD.stage IN ('APPLIED','QUARANTINED','FAILED') OR (NEW.stage NOT IN ('QUARANTINED','FAILED')
    AND (old_rank IS NULL OR new_rank IS NULL OR new_rank<old_rank)) THEN RAISE EXCEPTION 'offline sync lifecycle is terminal or regressed'; END IF;
  IF NEW.sync_schema_version IN (2,3,4,5,6,7) AND OLD.stage='QUEUED' AND NEW.stage='PUBLISHING'
    AND NEW.submission_state<>'SUBMISSION_ATTEMPTED' THEN RAISE EXCEPTION 'versioned offline batch must be marked attempted before its first network call'; END IF;
  RETURN NEW;
END;
$$;

COMMENT ON COLUMN rockdev.protected_photos.freeze_state IS
  'Retained legacy evidence only. Current topo runtime relies on immutable blob/background identity, not photo freeze state.';
COMMENT ON COLUMN rockdev.drawing_documents.export_freeze_state IS
  'Retained legacy export evidence only. Current authoring remains live and advances immutable drawing revisions.';
