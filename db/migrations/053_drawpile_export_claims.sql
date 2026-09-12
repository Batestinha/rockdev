-- Qualify claim columns that otherwise collide with PL/pgSQL output parameters.
-- Keep the existing worker function identities, grants, leases and receipt history.

-- Native freeze receipts belong to the export worker's claim ledger. Retain the
-- older adapter execution column/FK for immutable historical evidence only.
ALTER TABLE rockdev.drawing_export_jobs
  ADD COLUMN cut_assignment_claim_token uuid
    REFERENCES rockdev.drawpile_export_worker_claims(claim_token) ON DELETE RESTRICT;
DO $cut_shape$
DECLARE shape_name text; shape_count integer;
BEGIN
  SELECT count(*),min(conname) INTO shape_count,shape_name FROM pg_catalog.pg_constraint
  WHERE conrelid='rockdev.drawing_export_jobs'::regclass AND contype='c'
    AND pg_catalog.pg_get_expr(conbin,conrelid) LIKE '%cut_assignment_execution_key%';
  IF shape_count <> 1 THEN RAISE EXCEPTION 'unexpected export cut shape constraint'; END IF;
  EXECUTE format('ALTER TABLE rockdev.drawing_export_jobs DROP CONSTRAINT %I',shape_name);
END;
$cut_shape$;
ALTER TABLE rockdev.drawing_export_jobs
  ADD CONSTRAINT rockdev_export_cut_assignment_shape CHECK (
    (adapter_cut_session_ulid IS NULL AND adapter_cut_reset_start_id IS NULL
      AND adapter_cut_history_position IS NULL AND cut_assigned_at IS NULL
      AND cut_assignment_execution_key IS NULL AND cut_assignment_claim_token IS NULL)
    OR
    (adapter_cut_session_ulid IS NOT NULL AND adapter_cut_reset_start_id IS NOT NULL
      AND adapter_cut_history_position IS NOT NULL AND cut_assigned_at IS NOT NULL
      AND num_nonnulls(cut_assignment_execution_key,cut_assignment_claim_token)=1)
  );
CREATE FUNCTION rockdev.guard_export_cut_claim_binding()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP='UPDATE' AND OLD.adapter_cut_session_ulid IS NOT NULL THEN
    IF NEW.cut_assignment_claim_token IS DISTINCT FROM OLD.cut_assignment_claim_token THEN
      RAISE EXCEPTION 'export cut claim binding is immutable';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.adapter_cut_session_ulid IS NOT NULL AND (
    NEW.cut_assignment_execution_key IS NOT NULL OR NEW.cut_assignment_claim_token IS NULL
    OR NEW.adapter_cut_contract_version IS DISTINCT FROM 1
    OR NOT EXISTS (SELECT 1 FROM rockdev.drawpile_export_worker_claims claim
      WHERE claim.claim_token=NEW.cut_assignment_claim_token AND claim.export_job_id=NEW.id
        AND claim.phase='FREEZE' AND claim.outcome IS NULL
        AND claim.lease_expires_at > pg_catalog.clock_timestamp())
  ) THEN RAISE EXCEPTION 'new export cuts require their active native freeze claim'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER rockdev_export_cut_claim_binding BEFORE INSERT OR UPDATE ON rockdev.drawing_export_jobs
FOR EACH ROW EXECUTE FUNCTION rockdev.guard_export_cut_claim_binding();
REVOKE ALL ON FUNCTION rockdev.guard_export_cut_claim_binding() FROM PUBLIC;

CREATE OR REPLACE FUNCTION rockdev.claim_next_drawpile_export_freeze(
  target_worker_instance_id text,
  target_lease_seconds integer
)
RETURNS TABLE (
  claim_token uuid,
  export_job_id uuid,
  drawing_document_id uuid,
  drawpile_session_ulid text,
  idempotency_key text,
  payload_sha256 text,
  freeze_contract jsonb
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  candidate record;
  new_claim_token uuid;
  payload_value jsonb;
BEGIN
  IF target_worker_instance_id !~ '^[a-z0-9][a-z0-9._-]{0,127}$'
     OR target_lease_seconds NOT BETWEEN 30 AND 3600 THEN
    RAISE EXCEPTION 'invalid Drawpile export freeze claim contract';
  END IF;
  SELECT
    job.id AS job_id,
    job.reserved_bundle_id AS bundle_id,
    job.drawing_document_id AS document_id,
    document.drawpile_session_ulid AS session_ulid,
    document.session_alias,
    document.drawpile_photo_layer_id AS photo_layer_id,
    blob.sha256 AS background_blob_sha256,
    document.background_pixel_sha256,
    document.expected_admin_description_sha256,
    document.bootstrap_contract_sha256
  INTO candidate
  FROM rockdev.drawing_export_jobs AS job
  JOIN rockdev.drawing_documents AS document
    ON document.id = job.drawing_document_id
  JOIN rockdev.media_blobs AS blob ON blob.id = document.background_blob_id
  WHERE job.state IN ('QUEUED', 'RUNNING')
    AND job.adapter_cut_session_ulid IS NULL
    AND document.export_freeze_state = 'FREEZING'
    AND document.export_lease_job_id = job.id
    AND NOT EXISTS (
      SELECT 1
      FROM rockdev.drawpile_export_worker_claims AS active_claim
      WHERE active_claim.export_job_id = job.id
        AND active_claim.phase = 'FREEZE'
        AND active_claim.outcome IS NULL
        AND active_claim.lease_expires_at > pg_catalog.clock_timestamp()
    )
  ORDER BY job.requested_at, job.id
  FOR UPDATE OF job SKIP LOCKED
  LIMIT 1;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  WITH expired AS (
    UPDATE rockdev.drawpile_export_worker_claims AS retained_claim
    SET outcome = 'EXPIRED', completed_at = pg_catalog.clock_timestamp()
    WHERE retained_claim.export_job_id = candidate.job_id
      AND retained_claim.phase = 'FREEZE'
      AND retained_claim.outcome IS NULL
      AND retained_claim.lease_expires_at <= pg_catalog.clock_timestamp()
    RETURNING retained_claim.claim_token
  )
  INSERT INTO rockdev.drawpile_export_events (
    export_job_id, claim_token, event_type, detail
  )
  SELECT candidate.job_id, expired.claim_token, 'CLAIM_EXPIRED', '{}'::jsonb
  FROM expired;

  new_claim_token := public.gen_random_uuid();
  INSERT INTO rockdev.drawpile_export_worker_claims (
    claim_token, export_job_id, phase, worker_instance_id, lease_expires_at
  ) VALUES (
    new_claim_token,
    candidate.job_id,
    'FREEZE',
    target_worker_instance_id,
    pg_catalog.clock_timestamp() + pg_catalog.make_interval(secs => target_lease_seconds)
  );
  UPDATE rockdev.drawing_export_jobs
  SET state = 'RUNNING', started_at = COALESCE(started_at, pg_catalog.clock_timestamp())
  WHERE id = candidate.job_id;
  INSERT INTO rockdev.drawpile_export_events (
    export_job_id, claim_token, event_type, detail
  ) VALUES (
    candidate.job_id,
    new_claim_token,
    'FREEZE_CLAIMED',
    pg_catalog.jsonb_build_object('workerInstanceId', target_worker_instance_id)
  );
  payload_value := pg_catalog.jsonb_build_object(
    'drawingDocumentId', candidate.document_id,
    'exportJobId', candidate.job_id,
    'drawpileSessionUlid', candidate.session_ulid,
    'idempotencyKey', 'drawpile-export:' || candidate.job_id::text
  );
  RETURN QUERY SELECT
    new_claim_token,
    candidate.job_id::uuid,
    candidate.document_id::uuid,
    candidate.session_ulid::text,
    'drawpile-export:' || candidate.job_id::text,
    pg_catalog.encode(
      public.digest(pg_catalog.convert_to(payload_value::text, 'UTF8'), 'sha256'),
      'hex'
    ),
    pg_catalog.jsonb_build_object(
      'drawingExportBundleId', candidate.bundle_id,
      'sessionAlias', candidate.session_alias,
      'photoLayerId', candidate.photo_layer_id,
      'backgroundBlobSha256', candidate.background_blob_sha256,
      'backgroundPixelSha256', candidate.background_pixel_sha256,
      'adminDescriptionSha256', candidate.expected_admin_description_sha256,
      'bootstrapContractSha256', candidate.bootstrap_contract_sha256,
      'lineMappings', (
        SELECT pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'lineId', frozen.line_id,
            'semanticLayerId', frozen.semantic_layer_id,
            'stableCode', frozen.stable_code,
            'layerName', frozen.layer_name,
            'drawpileLayerId', frozen.drawpile_layer_id,
            'brushPolicy', frozen.brush_policy
          ) ORDER BY frozen.drawpile_layer_id
        )
        FROM rockdev.drawing_export_job_lines AS frozen
        WHERE frozen.export_job_id = candidate.job_id
      ),
      'routeBrushPolicy', 'AUTHENTICATED_ROUTE_BRUSH_ONLY',
      'annotationPolicy', 'REJECT_AT_EXPORT',
      'putImagePolicy', 'OPERATOR_ONLY'
    );
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.claim_next_drawpile_export_verification(
  target_worker_instance_id text,
  target_lease_seconds integer
)
RETURNS TABLE (
  claim_token uuid,
  export_job_id uuid,
  drawing_export_bundle_id uuid,
  drawing_document_id uuid,
  cut_session_ulid text,
  cut_reset_start_id bigint,
  cut_first_history_position bigint,
  cut_history_position bigint,
  cut_export_nonce text,
  cut_recording_file_name text,
  cut_recording_byte_size bigint,
  cut_recording_sha256 text,
  cut_policy_binding_sha256 text,
  cut_sealed_at text,
  background_blob_sha256 text,
  background_pixel_sha256 text,
  photo_drawpile_layer_id bigint,
  expected_admin_description_sha256 text,
  line_set jsonb
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  candidate record;
  new_claim_token uuid;
BEGIN
  IF target_worker_instance_id !~ '^[a-z0-9][a-z0-9._-]{0,127}$'
     OR target_lease_seconds NOT BETWEEN 30 AND 3600 THEN
    RAISE EXCEPTION 'invalid Drawpile export verification claim contract';
  END IF;
  SELECT
    job.id AS job_id,
    job.reserved_bundle_id AS bundle_id,
    job.drawing_document_id AS document_id,
    job.adapter_cut_session_ulid AS session_ulid,
    job.adapter_cut_reset_start_id AS reset_id,
    job.adapter_cut_first_history_position AS first_history_position,
    job.adapter_cut_history_position AS history_position,
    job.adapter_cut_export_nonce AS export_nonce,
    job.adapter_cut_recording_file_name AS recording_file_name,
    job.adapter_cut_recording_byte_size AS recording_byte_size,
    job.adapter_cut_recording_sha256 AS recording_sha256,
    job.adapter_cut_policy_binding_sha256 AS policy_binding_sha256,
    job.adapter_cut_sealed_at AS sealed_at,
    blob.sha256 AS blob_sha256,
    document.background_pixel_sha256 AS pixel_sha256,
    document.drawpile_photo_layer_id AS photo_layer_id,
    document.expected_admin_description_sha256 AS admin_description_sha256
  INTO candidate
  FROM rockdev.drawing_export_jobs AS job
  JOIN rockdev.drawing_documents AS document
    ON document.id = job.drawing_document_id
  JOIN rockdev.media_blobs AS blob ON blob.id = document.background_blob_id
  WHERE job.state = 'VERIFYING'
    AND document.export_freeze_state = 'FROZEN'
    AND job.adapter_cut_contract_version = 1
    AND document.export_lease_job_id = job.id
    AND NOT EXISTS (
      SELECT 1 FROM rockdev.drawing_export_bundles AS bundle
      WHERE bundle.export_job_id = job.id
    )
    AND NOT EXISTS (
      SELECT 1
      FROM rockdev.drawpile_export_worker_claims AS active_claim
      WHERE active_claim.export_job_id = job.id
        AND active_claim.phase = 'VERIFY'
        AND active_claim.outcome IS NULL
        AND active_claim.lease_expires_at > pg_catalog.clock_timestamp()
    )
  ORDER BY job.requested_at, job.id
  FOR UPDATE OF job SKIP LOCKED
  LIMIT 1;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  WITH expired AS (
    UPDATE rockdev.drawpile_export_worker_claims AS retained_claim
    SET outcome = 'EXPIRED', completed_at = pg_catalog.clock_timestamp()
    WHERE retained_claim.export_job_id = candidate.job_id
      AND retained_claim.phase = 'VERIFY'
      AND retained_claim.outcome IS NULL
      AND retained_claim.lease_expires_at <= pg_catalog.clock_timestamp()
    RETURNING retained_claim.claim_token
  )
  INSERT INTO rockdev.drawpile_export_events (
    export_job_id, claim_token, event_type, detail
  )
  SELECT candidate.job_id, expired.claim_token, 'CLAIM_EXPIRED', '{}'::jsonb
  FROM expired;

  new_claim_token := public.gen_random_uuid();
  INSERT INTO rockdev.drawpile_export_worker_claims (
    claim_token, export_job_id, phase, worker_instance_id, lease_expires_at
  ) VALUES (
    new_claim_token,
    candidate.job_id,
    'VERIFY',
    target_worker_instance_id,
    pg_catalog.clock_timestamp() + pg_catalog.make_interval(secs => target_lease_seconds)
  );
  INSERT INTO rockdev.drawpile_export_events (
    export_job_id, claim_token, event_type, detail
  ) VALUES (
    candidate.job_id,
    new_claim_token,
    'VERIFY_CLAIMED',
    pg_catalog.jsonb_build_object('workerInstanceId', target_worker_instance_id)
  );
  RETURN QUERY SELECT
    new_claim_token,
    candidate.job_id::uuid,
    candidate.bundle_id::uuid,
    candidate.document_id::uuid,
    candidate.session_ulid::text,
    candidate.reset_id::bigint,
    candidate.first_history_position::bigint,
    candidate.history_position::bigint,
    candidate.export_nonce::text,
    candidate.recording_file_name::text,
    candidate.recording_byte_size::bigint,
    candidate.recording_sha256::text,
    candidate.policy_binding_sha256::text,
    pg_catalog.to_char(
      candidate.sealed_at AT TIME ZONE 'UTC',
      'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
    ),
    candidate.blob_sha256::text,
    candidate.pixel_sha256::text,
    candidate.photo_layer_id::bigint,
    candidate.admin_description_sha256::text,
    (
      SELECT pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'lineId', frozen.line_id,
          'semanticLayerId', frozen.semantic_layer_id,
          'drawpileLayerId', frozen.drawpile_layer_id,
          'stableCode', frozen.stable_code,
          'layerName', frozen.layer_name,
          'brushPolicy', frozen.brush_policy
        ) ORDER BY frozen.drawpile_layer_id
      )
      FROM rockdev.drawing_export_job_lines AS frozen
      WHERE frozen.export_job_id = candidate.job_id
    );
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.claim_next_drawpile_export_publication(
  target_worker_instance_id text,
  target_lease_seconds integer
)
RETURNS TABLE (
  claim_token uuid,
  export_job_id uuid,
  export_artifact_id uuid,
  object_key text,
  sha256 text,
  byte_size bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  candidate record;
  new_claim_token uuid;
BEGIN
  IF target_worker_instance_id !~ '^[a-z0-9][a-z0-9._-]{0,127}$'
     OR target_lease_seconds NOT BETWEEN 30 AND 3600 THEN
    RAISE EXCEPTION 'invalid Drawpile export publication claim contract';
  END IF;
  SELECT
    job.id AS job_id,
    artifact.id AS artifact_id,
    artifact.object_key,
    artifact.sha256,
    artifact.byte_size
  INTO candidate
  FROM rockdev.drawing_export_jobs AS job
  JOIN rockdev.drawing_export_bundles AS bundle ON bundle.export_job_id = job.id
  JOIN rockdev.drawing_export_artifacts AS artifact
    ON artifact.bundle_id = bundle.id AND artifact.kind = 'PNG'
  LEFT JOIN rockdev.drawpile_export_source_publications AS publication
    ON publication.export_artifact_id = artifact.id
  WHERE job.state = 'SUCCEEDED'
    AND NOT EXISTS (
      SELECT 1
      FROM rockdev.drawpile_export_worker_claims AS completed_claim
      WHERE completed_claim.export_job_id = job.id
        AND completed_claim.phase = 'PUBLISH'
        AND completed_claim.outcome = 'COMPLETED'
    )
    AND NOT EXISTS (
      SELECT 1
      FROM rockdev.drawpile_export_worker_claims AS active_claim
      WHERE active_claim.export_job_id = job.id
        AND active_claim.phase = 'PUBLISH'
        AND active_claim.outcome IS NULL
        AND active_claim.lease_expires_at > pg_catalog.clock_timestamp()
    )
  ORDER BY job.completed_at, job.id
  FOR UPDATE OF job SKIP LOCKED
  LIMIT 1;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  WITH expired AS (
    UPDATE rockdev.drawpile_export_worker_claims AS retained_claim
    SET outcome = 'EXPIRED', completed_at = pg_catalog.clock_timestamp()
    WHERE retained_claim.export_job_id = candidate.job_id
      AND retained_claim.phase = 'PUBLISH'
      AND retained_claim.outcome IS NULL
      AND retained_claim.lease_expires_at <= pg_catalog.clock_timestamp()
    RETURNING retained_claim.claim_token
  )
  INSERT INTO rockdev.drawpile_export_events (
    export_job_id, claim_token, event_type, detail
  )
  SELECT candidate.job_id, expired.claim_token, 'CLAIM_EXPIRED', '{}'::jsonb
  FROM expired;
  new_claim_token := public.gen_random_uuid();
  INSERT INTO rockdev.drawpile_export_worker_claims (
    claim_token, export_job_id, phase, worker_instance_id, lease_expires_at
  ) VALUES (
    new_claim_token,
    candidate.job_id,
    'PUBLISH',
    target_worker_instance_id,
    pg_catalog.clock_timestamp() + pg_catalog.make_interval(secs => target_lease_seconds)
  );
  INSERT INTO rockdev.drawpile_export_events (
    export_job_id, claim_token, event_type, detail
  ) VALUES (
    candidate.job_id,
    new_claim_token,
    'PUBLISH_CLAIMED',
    pg_catalog.jsonb_build_object('workerInstanceId', target_worker_instance_id)
  );
  RETURN QUERY SELECT
    new_claim_token,
    candidate.job_id::uuid,
    candidate.artifact_id::uuid,
    candidate.object_key::text,
    candidate.sha256::text,
    candidate.byte_size::bigint;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.record_drawpile_export_freeze(
  target_claim_token uuid,
  target_session_ulid text,
  target_export_nonce text,
  target_recording_file_name text,
  target_recording_byte_size bigint,
  target_recording_sha256 text,
  target_policy_binding_sha256 text,
  target_reset_start_id bigint,
  target_first_history_position bigint,
  target_history_position bigint,
  target_sealed_at timestamptz
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  retained_claim rockdev.drawpile_export_worker_claims%ROWTYPE;
  retained_job rockdev.drawing_export_jobs%ROWTYPE;
  retained_document rockdev.drawing_documents%ROWTYPE;
BEGIN
  SELECT * INTO retained_claim
  FROM rockdev.drawpile_export_worker_claims
  WHERE claim_token = target_claim_token
  FOR UPDATE;
  IF NOT FOUND OR retained_claim.phase <> 'FREEZE' THEN
    RAISE EXCEPTION 'Drawpile export freeze claim not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO STRICT retained_job
  FROM rockdev.drawing_export_jobs
  WHERE id = retained_claim.export_job_id
  FOR UPDATE;
  SELECT * INTO STRICT retained_document
  FROM rockdev.drawing_documents
  WHERE id = retained_job.drawing_document_id
  FOR UPDATE;

  IF retained_claim.outcome = 'COMPLETED' THEN
    IF retained_job.adapter_cut_session_ulid = target_session_ulid
       AND retained_job.adapter_cut_export_nonce = target_export_nonce
       AND retained_job.adapter_cut_recording_file_name = target_recording_file_name
       AND retained_job.adapter_cut_recording_byte_size = target_recording_byte_size
       AND retained_job.adapter_cut_recording_sha256 = target_recording_sha256
       AND retained_job.adapter_cut_policy_binding_sha256 = target_policy_binding_sha256
       AND retained_job.adapter_cut_reset_start_id = target_reset_start_id
       AND retained_job.adapter_cut_first_history_position = target_first_history_position
       AND retained_job.adapter_cut_history_position = target_history_position
       AND retained_job.adapter_cut_sealed_at = target_sealed_at THEN
      RETURN 'REPLAYED';
    END IF;
    RAISE EXCEPTION 'Drawpile export freeze replay conflicts with retained cut'
      USING ERRCODE = '23505';
  END IF;
  IF retained_claim.outcome IS NOT NULL
     OR retained_claim.lease_expires_at <= pg_catalog.clock_timestamp()
     OR retained_document.export_freeze_state <> 'FREEZING'
     OR retained_document.export_lease_job_id <> retained_job.id
     OR retained_document.drawpile_session_ulid IS DISTINCT FROM target_session_ulid
     OR target_session_ulid !~ '^[0-7][0-9a-hjkmnp-tv-z]{25}$'
     OR target_export_nonce !~ '^[a-f0-9]{64}$'
     OR target_recording_file_name <> '.topomare-export-' || target_session_ulid ||
       '-' || target_export_nonce || '.dprec'
     OR target_recording_byte_size NOT BETWEEN 1 AND 536870912
     OR target_recording_sha256 !~ '^[a-f0-9]{64}$'
     OR target_policy_binding_sha256 !~ '^[a-f0-9]{64}$'
     OR target_reset_start_id NOT BETWEEN 1 AND 4294967295
     OR target_first_history_position NOT BETWEEN 0 AND 4294967295
     OR target_history_position NOT BETWEEN target_first_history_position AND 4294967295
     OR target_sealed_at IS NULL
     OR target_sealed_at > pg_catalog.clock_timestamp() + interval '5 minutes' THEN
    RAISE EXCEPTION 'Drawpile export freeze completion conflicts with its claim'
      USING ERRCODE = '23505';
  END IF;

  UPDATE rockdev.drawing_export_jobs
  SET adapter_cut_session_ulid = target_session_ulid,
      adapter_cut_contract_version = 1,
      adapter_cut_export_nonce = target_export_nonce,
      adapter_cut_recording_file_name = target_recording_file_name,
      adapter_cut_recording_byte_size = target_recording_byte_size,
      adapter_cut_recording_sha256 = target_recording_sha256,
      adapter_cut_policy_binding_sha256 = target_policy_binding_sha256,
      adapter_cut_reset_start_id = target_reset_start_id,
      adapter_cut_first_history_position = target_first_history_position,
      adapter_cut_history_position = target_history_position,
      adapter_cut_sealed_at = target_sealed_at,
      cut_assigned_at = pg_catalog.clock_timestamp(),
      cut_assignment_claim_token = target_claim_token,
      state = 'VERIFYING'
  WHERE id = retained_job.id;
  UPDATE rockdev.drawing_documents
  SET export_freeze_state = 'FROZEN',
      frozen_cut_session_ulid = target_session_ulid,
      frozen_cut_reset_start_id = target_reset_start_id,
      frozen_cut_history_position = target_history_position
  WHERE id = retained_document.id;
  UPDATE rockdev.drawpile_export_worker_claims
  SET outcome = 'COMPLETED', completed_at = pg_catalog.clock_timestamp()
  WHERE claim_token = target_claim_token;
  UPDATE rockdev.outbox
  SET delivered_at = COALESCE(delivered_at, pg_catalog.clock_timestamp()),
      attempts = attempts + CASE WHEN delivered_at IS NULL THEN 1 ELSE 0 END,
      last_error = NULL
  WHERE topic = 'drawpile.export.freeze'
    AND aggregate_id = retained_document.id
    AND payload ->> 'exportJobId' = retained_job.id::text;
  INSERT INTO rockdev.drawpile_export_events (
    export_job_id, claim_token, event_type, detail
  ) VALUES (
    retained_job.id,
    target_claim_token,
    'FREEZE_RECORDED',
    pg_catalog.jsonb_build_object(
      'sessionUlid', target_session_ulid,
      'exportNonce', target_export_nonce,
      'recordingFileName', target_recording_file_name,
      'recordingByteSize', target_recording_byte_size,
      'recordingSha256', target_recording_sha256,
      'policyBindingSha256', target_policy_binding_sha256,
      'resetStartId', target_reset_start_id,
      'firstHistoryPosition', target_first_history_position,
      'historyPosition', target_history_position,
      'sealedAt', target_sealed_at
    )
  );
  RETURN 'APPLIED';
END;
$$;
