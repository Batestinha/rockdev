-- Crash-safe Drawpile export request, freeze, verification, and identity provisioning.
-- Existing export evidence remains immutable; workers mutate lifecycle state only through
-- the security-definer functions in this migration.

ALTER TYPE rockdev.export_artifact_kind ADD VALUE IF NOT EXISTS 'SIGNED_MANIFEST';

ALTER TABLE rockdev.drawing_export_jobs
  ADD COLUMN reserved_bundle_id uuid,
  ADD COLUMN adapter_cut_contract_version smallint CHECK (adapter_cut_contract_version = 1),
  ADD COLUMN adapter_cut_export_nonce text CHECK (adapter_cut_export_nonce ~ '^[a-f0-9]{64}$'),
  ADD COLUMN adapter_cut_recording_file_name text,
  ADD COLUMN adapter_cut_recording_byte_size bigint
    CHECK (adapter_cut_recording_byte_size BETWEEN 1 AND 536870912),
  ADD COLUMN adapter_cut_recording_sha256 text
    CHECK (adapter_cut_recording_sha256 ~ '^[a-f0-9]{64}$'),
  ADD COLUMN adapter_cut_policy_binding_sha256 text
    CHECK (adapter_cut_policy_binding_sha256 ~ '^[a-f0-9]{64}$'),
  ADD COLUMN adapter_cut_first_history_position rockdev.drawpile_history_counter,
  ADD COLUMN adapter_cut_sealed_at timestamptz;

UPDATE rockdev.drawing_export_jobs AS job
SET reserved_bundle_id = COALESCE(
  (SELECT bundle.id FROM rockdev.drawing_export_bundles AS bundle
   WHERE bundle.export_job_id = job.id),
  public.gen_random_uuid()
);

ALTER TABLE rockdev.drawing_export_jobs
  ALTER COLUMN reserved_bundle_id SET DEFAULT public.gen_random_uuid(),
  ALTER COLUMN reserved_bundle_id SET NOT NULL,
  ADD CONSTRAINT rockdev_drawing_export_job_reserved_bundle_unique
    UNIQUE (reserved_bundle_id),
  ADD CONSTRAINT rockdev_drawing_export_native_cut_shape CHECK (
    (
      adapter_cut_contract_version IS NULL
      AND adapter_cut_export_nonce IS NULL
      AND adapter_cut_recording_file_name IS NULL
      AND adapter_cut_recording_byte_size IS NULL
      AND adapter_cut_recording_sha256 IS NULL
      AND adapter_cut_policy_binding_sha256 IS NULL
      AND adapter_cut_first_history_position IS NULL
      AND adapter_cut_sealed_at IS NULL
    )
    OR
    (
      adapter_cut_contract_version = 1
      AND adapter_cut_session_ulid IS NOT NULL
      AND adapter_cut_export_nonce IS NOT NULL
      AND adapter_cut_recording_file_name = '.topomare-export-' ||
        adapter_cut_session_ulid || '-' || adapter_cut_export_nonce || '.dprec'
      AND adapter_cut_recording_byte_size IS NOT NULL
      AND adapter_cut_recording_sha256 IS NOT NULL
      AND adapter_cut_policy_binding_sha256 IS NOT NULL
      AND adapter_cut_first_history_position IS NOT NULL
      AND adapter_cut_first_history_position <= adapter_cut_history_position
      AND adapter_cut_sealed_at IS NOT NULL
    )
  );

CREATE FUNCTION rockdev.prevent_drawpile_native_cut_rewrite()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.reserved_bundle_id <> OLD.reserved_bundle_id THEN
    RAISE EXCEPTION 'reserved Drawpile export bundle identity is immutable';
  END IF;
  IF OLD.adapter_cut_contract_version IS NOT NULL AND (
    NEW.adapter_cut_contract_version IS DISTINCT FROM OLD.adapter_cut_contract_version
    OR NEW.adapter_cut_export_nonce IS DISTINCT FROM OLD.adapter_cut_export_nonce
    OR NEW.adapter_cut_recording_file_name IS DISTINCT FROM OLD.adapter_cut_recording_file_name
    OR NEW.adapter_cut_recording_byte_size IS DISTINCT FROM OLD.adapter_cut_recording_byte_size
    OR NEW.adapter_cut_recording_sha256 IS DISTINCT FROM OLD.adapter_cut_recording_sha256
    OR NEW.adapter_cut_policy_binding_sha256 IS DISTINCT FROM OLD.adapter_cut_policy_binding_sha256
    OR NEW.adapter_cut_first_history_position IS DISTINCT FROM OLD.adapter_cut_first_history_position
    OR NEW.adapter_cut_sealed_at IS DISTINCT FROM OLD.adapter_cut_sealed_at
  ) THEN
    RAISE EXCEPTION 'native Drawpile export cut evidence is immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_drawpile_native_cut_immutable
BEFORE UPDATE ON rockdev.drawing_export_jobs
FOR EACH ROW EXECUTE FUNCTION rockdev.prevent_drawpile_native_cut_rewrite();

CREATE TABLE rockdev.drawing_export_job_lines (
  export_job_id uuid NOT NULL
    REFERENCES rockdev.drawing_export_jobs(id) ON DELETE RESTRICT,
  line_id uuid NOT NULL REFERENCES rockdev.topo_lines(id) ON DELETE RESTRICT,
  semantic_layer_id uuid NOT NULL,
  drawpile_layer_id bigint NOT NULL CHECK (drawpile_layer_id BETWEEN 1 AND 8388607),
  stable_code text NOT NULL CHECK (stable_code ~ '^R[0-9]{3,}$'),
  layer_name text NOT NULL CHECK (length(layer_name) BETWEEN 1 AND 160),
  brush_policy text NOT NULL CHECK (brush_policy = 'AUTHENTICATED_ROUTE_BRUSH_ONLY'),
  frozen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (export_job_id, line_id),
  UNIQUE (export_job_id, semantic_layer_id),
  UNIQUE (export_job_id, drawpile_layer_id)
);

CREATE TRIGGER rockdev_drawing_export_job_lines_immutable
BEFORE UPDATE OR DELETE ON rockdev.drawing_export_job_lines
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE TRIGGER rockdev_drawing_export_job_lines_reject_truncate
BEFORE TRUNCATE ON rockdev.drawing_export_job_lines
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE TABLE rockdev.drawpile_export_worker_claims (
  claim_token uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  export_job_id uuid NOT NULL
    REFERENCES rockdev.drawing_export_jobs(id) ON DELETE RESTRICT,
  phase text NOT NULL CHECK (phase IN ('FREEZE', 'VERIFY', 'PUBLISH')),
  worker_instance_id text NOT NULL
    CHECK (worker_instance_id ~ '^[a-z0-9][a-z0-9._-]{0,127}$'),
  claimed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_expires_at timestamptz NOT NULL,
  outcome text CHECK (outcome IN ('COMPLETED', 'FAILED', 'EXPIRED')),
  completed_at timestamptz,
  CHECK (lease_expires_at > claimed_at),
  CHECK ((outcome IS NULL) = (completed_at IS NULL))
);

CREATE UNIQUE INDEX rockdev_drawpile_export_active_claim_unique
ON rockdev.drawpile_export_worker_claims (export_job_id, phase)
WHERE outcome IS NULL;

CREATE FUNCTION rockdev.prevent_drawpile_export_claim_rewrite()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'DELETE'
     OR NEW.claim_token <> OLD.claim_token
     OR NEW.export_job_id <> OLD.export_job_id
     OR NEW.phase <> OLD.phase
     OR NEW.worker_instance_id <> OLD.worker_instance_id
     OR NEW.claimed_at <> OLD.claimed_at
     OR NEW.lease_expires_at <> OLD.lease_expires_at
     OR OLD.outcome IS NOT NULL
     OR NEW.outcome IS NULL
     OR NEW.completed_at IS NULL THEN
    RAISE EXCEPTION 'Drawpile export claim history is immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_drawpile_export_claim_history_guard
BEFORE UPDATE OR DELETE ON rockdev.drawpile_export_worker_claims
FOR EACH ROW EXECUTE FUNCTION rockdev.prevent_drawpile_export_claim_rewrite();

CREATE TABLE rockdev.drawpile_export_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  export_job_id uuid NOT NULL
    REFERENCES rockdev.drawing_export_jobs(id) ON DELETE RESTRICT,
  claim_token uuid REFERENCES rockdev.drawpile_export_worker_claims(claim_token)
    ON DELETE RESTRICT,
  event_type text NOT NULL CHECK (
    event_type IN (
      'REQUESTED', 'FREEZE_CLAIMED', 'FREEZE_RECORDED',
      'VERIFY_CLAIMED', 'VERIFICATION_RECORDED', 'PUBLISH_CLAIMED',
      'PUBLICATION_RECEIPTED', 'FAILED', 'CLAIM_EXPIRED'
    )
  ),
  detail jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(detail) = 'object'),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TRIGGER rockdev_drawpile_export_events_immutable
BEFORE UPDATE OR DELETE ON rockdev.drawpile_export_events
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE TRIGGER rockdev_drawpile_export_events_reject_truncate
BEFORE TRUNCATE ON rockdev.drawpile_export_events
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE FUNCTION rockdev.provision_drawpile_identity_alias_v2(
  target_user_id uuid,
  provisioner_user_id uuid
)
RETURNS TABLE (alias text, replayed boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  retained_alias text;
BEGIN
  IF target_user_id IS NULL OR provisioner_user_id IS NULL THEN
    RAISE EXCEPTION 'Drawpile target and provisioner actor UUIDs are required';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(target_user_id::text, 274180)
  );
  SELECT identity.alias INTO retained_alias
  FROM rockdev.drawpile_identity_aliases AS identity
  WHERE identity.user_id = target_user_id;
  IF retained_alias IS NOT NULL THEN
    RETURN QUERY SELECT retained_alias, true;
    RETURN;
  END IF;
  retained_alias := rockdev.provision_drawpile_identity_alias(
    target_user_id,
    provisioner_user_id
  );
  RETURN QUERY SELECT retained_alias, false;
END;
$$;

CREATE FUNCTION rockdev.request_drawpile_export(
  target_drawing_document_id uuid,
  target_actor_user_id uuid
)
RETURNS TABLE (export_job_id uuid, replayed boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  document rockdev.drawing_documents%ROWTYPE;
  retained_job_id uuid;
  active_line_count integer;
  request_key text;
  command_key text;
BEGIN
  IF target_drawing_document_id IS NULL OR target_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'drawing document and actor UUID are required';
  END IF;
  SELECT * INTO document
  FROM rockdev.drawing_documents
  WHERE id = target_drawing_document_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'drawing document not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT job.id INTO retained_job_id
  FROM rockdev.drawing_export_jobs AS job
  WHERE job.drawing_document_id = document.id
  ORDER BY job.requested_at, job.id
  LIMIT 1;
  IF retained_job_id IS NOT NULL THEN
    RETURN QUERY SELECT retained_job_id, true;
    RETURN;
  END IF;

  IF document.state <> 'ACTIVE'
     OR document.drawpile_session_ulid IS NULL
     OR document.drawpile_photo_layer_id IS NULL
     OR document.export_freeze_state <> 'EDITABLE' THEN
    RAISE EXCEPTION 'drawing document is not exportable' USING ERRCODE = '23514';
  END IF;
  SELECT count(*)::integer INTO active_line_count
  FROM rockdev.topo_lines AS line
  WHERE line.drawing_document_id = document.id
    AND line.state = 'ACTIVE';
  IF active_line_count NOT BETWEEN 1 AND 256 OR EXISTS (
    SELECT 1
    FROM rockdev.topo_lines AS line
    WHERE line.drawing_document_id = document.id
      AND line.state = 'ACTIVE'
      AND (
        line.drawpile_layer_id IS NULL
        OR line.brush_policy <> 'AUTHENTICATED_ROUTE_BRUSH_ONLY'
      )
  ) THEN
    RAISE EXCEPTION 'active Drawpile line set is incomplete' USING ERRCODE = '23514';
  END IF;

  retained_job_id := public.gen_random_uuid();
  request_key := 'drawpile-export:' || document.id::text;
  command_key := 'drawpile-export:' || retained_job_id::text;
  INSERT INTO rockdev.drawing_export_jobs (
    id, drawing_document_id, idempotency_key, requested_by
  ) VALUES (
    retained_job_id, document.id, request_key, target_actor_user_id
  );
  INSERT INTO rockdev.drawing_export_job_lines (
    export_job_id, line_id, semantic_layer_id, drawpile_layer_id,
    stable_code, layer_name, brush_policy
  )
  SELECT
    retained_job_id, line.id, line.semantic_layer_id, line.drawpile_layer_id,
    line.stable_code,
    rockdev.drawpile_route_layer_name(line.stable_code, line.label),
    line.brush_policy
  FROM rockdev.topo_lines AS line
  WHERE line.drawing_document_id = document.id
    AND line.state = 'ACTIVE'
  ORDER BY line.stable_code, line.id;

  UPDATE rockdev.drawing_documents
  SET export_freeze_state = 'FREEZING',
      export_lease_job_id = retained_job_id,
      export_lease_expires_at = 'infinity'::timestamptz
  WHERE id = document.id;

  INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
  VALUES (
    'drawpile.export.freeze',
    document.id,
    pg_catalog.jsonb_build_object(
      'drawingDocumentId', document.id,
      'exportJobId', retained_job_id,
      'drawpileSessionUlid', document.drawpile_session_ulid,
      'idempotencyKey', command_key
    )
  );
  INSERT INTO rockdev.drawpile_export_events (export_job_id, event_type, detail)
  VALUES (
    retained_job_id,
    'REQUESTED',
    pg_catalog.jsonb_build_object(
      'actorUserId', target_actor_user_id,
      'activeLineCount', active_line_count,
      'idempotencyKey', request_key
    )
  );
  INSERT INTO rockdev.audit_events (
    actor_user_id, action, target_type, target_id, detail
  ) VALUES (
    target_actor_user_id,
    'drawpile.export.requested',
    'drawing.export',
    retained_job_id::text,
    pg_catalog.jsonb_build_object(
      'drawingDocumentId', document.id,
      'activeLineCount', active_line_count
    )
  );
  RETURN QUERY SELECT retained_job_id, false;
END;
$$;

CREATE FUNCTION rockdev.guard_drawpile_export_freeze_outbox()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.topic = 'drawpile.export.freeze' AND (
    NOT rockdev.jsonb_has_exact_keys(
      NEW.payload,
      ARRAY[
        'drawingDocumentId', 'exportJobId', 'drawpileSessionUlid', 'idempotencyKey'
      ]
    )
    OR NOT EXISTS (
      SELECT 1
      FROM rockdev.drawing_export_jobs AS job
      JOIN rockdev.drawing_documents AS document
        ON document.id = job.drawing_document_id
      WHERE document.id = NEW.aggregate_id
        AND job.id::text = NEW.payload ->> 'exportJobId'
        AND document.id::text = NEW.payload ->> 'drawingDocumentId'
        AND document.drawpile_session_ulid = NEW.payload ->> 'drawpileSessionUlid'
        AND NEW.payload ->> 'idempotencyKey' = 'drawpile-export:' || job.id::text
        AND document.export_freeze_state = 'FREEZING'
        AND document.export_lease_job_id = job.id
        AND job.state = 'QUEUED'
    )
  ) THEN
    RAISE EXCEPTION 'Drawpile export-freeze outbox payload does not match its job';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_drawpile_export_freeze_outbox_guard
BEFORE INSERT ON rockdev.outbox
FOR EACH ROW EXECUTE FUNCTION rockdev.guard_drawpile_export_freeze_outbox();

CREATE FUNCTION rockdev.claim_next_drawpile_export_freeze(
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
    UPDATE rockdev.drawpile_export_worker_claims
    SET outcome = 'EXPIRED', completed_at = pg_catalog.clock_timestamp()
    WHERE export_job_id = candidate.job_id
      AND phase = 'FREEZE'
      AND outcome IS NULL
      AND lease_expires_at <= pg_catalog.clock_timestamp()
    RETURNING claim_token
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

CREATE FUNCTION rockdev.record_drawpile_export_freeze(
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
      cut_assignment_execution_key = target_claim_token::text,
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

CREATE FUNCTION rockdev.claim_next_drawpile_export_verification(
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
    UPDATE rockdev.drawpile_export_worker_claims
    SET outcome = 'EXPIRED', completed_at = pg_catalog.clock_timestamp()
    WHERE export_job_id = candidate.job_id
      AND phase = 'VERIFY'
      AND outcome IS NULL
      AND lease_expires_at <= pg_catalog.clock_timestamp()
    RETURNING claim_token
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

CREATE FUNCTION rockdev.complete_drawpile_export_verification(
  target_claim_token uuid,
  target_bundle jsonb,
  target_artifacts jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  retained_claim rockdev.drawpile_export_worker_claims%ROWTYPE;
  retained_job rockdev.drawing_export_jobs%ROWTYPE;
  retained_bundle_id uuid;
BEGIN
  SELECT * INTO retained_claim
  FROM rockdev.drawpile_export_worker_claims
  WHERE claim_token = target_claim_token
  FOR UPDATE;
  IF NOT FOUND OR retained_claim.phase <> 'VERIFY' THEN
    RAISE EXCEPTION 'Drawpile export verification claim not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO STRICT retained_job
  FROM rockdev.drawing_export_jobs
  WHERE id = retained_claim.export_job_id
  FOR UPDATE;

  IF retained_claim.outcome = 'COMPLETED' THEN
    SELECT id INTO STRICT retained_bundle_id
    FROM rockdev.drawing_export_bundles
    WHERE export_job_id = retained_job.id;
    IF retained_bundle_id::text = target_bundle ->> 'id' THEN
      RETURN retained_bundle_id;
    END IF;
    RAISE EXCEPTION 'Drawpile export verification replay conflicts with retained bundle'
      USING ERRCODE = '23505';
  END IF;
  IF retained_claim.outcome IS NOT NULL
     OR retained_claim.lease_expires_at <= pg_catalog.clock_timestamp()
     OR retained_job.state <> 'VERIFYING'
     OR NOT rockdev.jsonb_has_exact_keys(
       target_bundle,
       ARRAY[
         'id', 'manifest', 'manifestSha256', 'bundleSha256',
         'backgroundBlobSha256', 'backgroundPixelSha256',
         'replayedBackgroundPixelSha256', 'rawHistorySha256',
         'filteredHistorySha256', 'deniedMessageCount',
         'deniedMessageAuditSha256', 'annotationMessageCount',
         'operatorPutImageCount', 'untrustedPutImageCount',
         'photoDrawpileLayerId', 'photoLayerBottomVerified',
         'activeLineMappingVerified', 'routeBrushPolicyVerified',
         'caughtUpIndexEchoVerified', 'observedAdminDescriptionSha256',
         'rawRecordingSealSha256', 'rawRecordingSealedAt',
         'replayToolDigestSha256', 'protocolDigestSha256',
         'aclVerified', 'replayVerified', 'verifierServiceId',
         'verifierKeyId', 'verificationSignature', 'verifiedAt'
       ]
     )
     OR pg_catalog.jsonb_typeof(target_artifacts) <> 'array'
     OR pg_catalog.jsonb_array_length(target_artifacts) <> 7
     OR target_bundle ->> 'id' <> retained_job.reserved_bundle_id::text
     OR target_bundle ->> 'rawHistorySha256' <> retained_job.adapter_cut_recording_sha256
     OR target_bundle ->> 'rawRecordingSealSha256' <> retained_job.adapter_cut_recording_sha256
     OR (target_bundle ->> 'rawRecordingSealedAt')::timestamptz <>
       retained_job.adapter_cut_sealed_at
     OR target_bundle ->> 'manifestSha256' <>
       rockdev.canonical_json_sha256(target_bundle -> 'manifest') THEN
    RAISE EXCEPTION 'Drawpile export verification completion is invalid'
      USING ERRCODE = '23514';
  END IF;

  retained_bundle_id := (target_bundle ->> 'id')::uuid;
  INSERT INTO rockdev.drawing_export_bundles (
    id, export_job_id, drawing_document_id,
    cut_session_ulid, cut_reset_start_id, cut_history_position,
    manifest, manifest_sha256, bundle_sha256,
    background_blob_sha256, background_pixel_sha256,
    replayed_background_pixel_sha256, raw_history_sha256,
    filtered_history_sha256, denied_message_count,
    denied_message_audit_sha256, annotation_message_count,
    operator_put_image_count, untrusted_put_image_count,
    photo_drawpile_layer_id, photo_layer_bottom_verified,
    active_line_mapping_verified, route_brush_policy_verified,
    caught_up_index_echo_verified, observed_admin_description_sha256,
    raw_recording_seal_sha256, raw_recording_sealed_at,
    replay_tool_digest_sha256, protocol_digest_sha256,
    acl_verified, replay_verified, verifier_service_id, verifier_key_id,
    verification_signature, verified_at
  ) VALUES (
    retained_bundle_id, retained_job.id, retained_job.drawing_document_id,
    retained_job.adapter_cut_session_ulid,
    retained_job.adapter_cut_reset_start_id,
    retained_job.adapter_cut_history_position,
    target_bundle -> 'manifest', target_bundle ->> 'manifestSha256',
    target_bundle ->> 'bundleSha256', target_bundle ->> 'backgroundBlobSha256',
    target_bundle ->> 'backgroundPixelSha256',
    target_bundle ->> 'replayedBackgroundPixelSha256',
    target_bundle ->> 'rawHistorySha256', target_bundle ->> 'filteredHistorySha256',
    (target_bundle ->> 'deniedMessageCount')::bigint,
    target_bundle ->> 'deniedMessageAuditSha256',
    (target_bundle ->> 'annotationMessageCount')::bigint,
    (target_bundle ->> 'operatorPutImageCount')::bigint,
    (target_bundle ->> 'untrustedPutImageCount')::bigint,
    (target_bundle ->> 'photoDrawpileLayerId')::bigint,
    (target_bundle ->> 'photoLayerBottomVerified')::boolean,
    (target_bundle ->> 'activeLineMappingVerified')::boolean,
    (target_bundle ->> 'routeBrushPolicyVerified')::boolean,
    (target_bundle ->> 'caughtUpIndexEchoVerified')::boolean,
    target_bundle ->> 'observedAdminDescriptionSha256',
    target_bundle ->> 'rawRecordingSealSha256',
    (target_bundle ->> 'rawRecordingSealedAt')::timestamptz,
    target_bundle ->> 'replayToolDigestSha256',
    target_bundle ->> 'protocolDigestSha256',
    (target_bundle ->> 'aclVerified')::boolean,
    (target_bundle ->> 'replayVerified')::boolean,
    target_bundle ->> 'verifierServiceId', target_bundle ->> 'verifierKeyId',
    target_bundle ->> 'verificationSignature',
    (target_bundle ->> 'verifiedAt')::timestamptz
  );

  INSERT INTO rockdev.drawing_export_line_mappings (
    bundle_id, line_id, semantic_layer_id, drawpile_layer_id
  )
  SELECT retained_bundle_id, frozen.line_id, frozen.semantic_layer_id,
         frozen.drawpile_layer_id
  FROM rockdev.drawing_export_job_lines AS frozen
  WHERE frozen.export_job_id = retained_job.id
  ORDER BY frozen.stable_code, frozen.line_id;

  INSERT INTO rockdev.drawing_export_artifacts (
    id, bundle_id, kind, object_key, sha256, byte_size, mime_type
  )
  SELECT
    artifact.id,
    retained_bundle_id,
    artifact.kind::rockdev.export_artifact_kind,
    artifact.object_key,
    artifact.sha256,
    artifact.byte_size,
    artifact.mime_type
  FROM pg_catalog.jsonb_to_recordset(target_artifacts) AS artifact(
    id uuid,
    kind text,
    object_key text,
    sha256 text,
    byte_size bigint,
    mime_type text
  );
  IF (
    SELECT pg_catalog.count(DISTINCT artifact.kind)
    FROM rockdev.drawing_export_artifacts AS artifact
    WHERE artifact.bundle_id = retained_bundle_id
  ) <> 7
  OR EXISTS (
    SELECT required.kind
    FROM pg_catalog.unnest(ARRAY[
      'RAW_DPREC', 'ACL_FILTERED_DPREC', 'DENIED_MESSAGE_AUDIT',
      'DPCS', 'ORA', 'PNG', 'SIGNED_MANIFEST'
    ]::text[]) AS required(kind)
    WHERE NOT EXISTS (
      SELECT 1 FROM rockdev.drawing_export_artifacts AS artifact
      WHERE artifact.bundle_id = retained_bundle_id
        AND artifact.kind::text = required.kind
    )
  )
  OR NOT EXISTS (
    SELECT 1
    FROM rockdev.drawing_export_artifacts AS artifact
    WHERE artifact.bundle_id = retained_bundle_id
      AND artifact.kind::text = 'SIGNED_MANIFEST'
      AND artifact.mime_type = 'application/json'
      AND artifact.sha256 = rockdev.canonical_json_sha256(
        pg_catalog.jsonb_build_object(
          'schemaVersion', 1,
          'manifest', target_bundle -> 'manifest',
          'manifestSha256', target_bundle ->> 'manifestSha256',
          'verifierKeyId', target_bundle ->> 'verifierKeyId',
          'verificationSignature', target_bundle ->> 'verificationSignature'
        )
      )
  )
  OR NOT rockdev.export_bundle_has_exact_line_mapping(retained_bundle_id) THEN
    RAISE EXCEPTION 'Drawpile export artifact or line set is incomplete'
      USING ERRCODE = '23514';
  END IF;

  UPDATE rockdev.drawing_export_jobs
  SET state = 'SUCCEEDED', completed_at = pg_catalog.clock_timestamp()
  WHERE id = retained_job.id;
  UPDATE rockdev.drawpile_export_worker_claims
  SET outcome = 'COMPLETED', completed_at = pg_catalog.clock_timestamp()
  WHERE claim_token = target_claim_token;
  INSERT INTO rockdev.drawpile_export_events (
    export_job_id, claim_token, event_type, detail
  ) VALUES (
    retained_job.id,
    target_claim_token,
    'VERIFICATION_RECORDED',
    pg_catalog.jsonb_build_object('bundleId', retained_bundle_id)
  );
  RETURN retained_bundle_id;
END;
$$;

CREATE FUNCTION rockdev.fail_drawpile_export_claim(
  target_claim_token uuid,
  target_failure_code text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  retained_claim rockdev.drawpile_export_worker_claims%ROWTYPE;
  retained_job rockdev.drawing_export_jobs%ROWTYPE;
BEGIN
  IF target_failure_code !~ '^[a-z0-9_]{1,80}$' THEN
    RAISE EXCEPTION 'Drawpile export failure code is invalid';
  END IF;
  SELECT * INTO retained_claim
  FROM rockdev.drawpile_export_worker_claims
  WHERE claim_token = target_claim_token
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Drawpile export claim not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO STRICT retained_job
  FROM rockdev.drawing_export_jobs
  WHERE id = retained_claim.export_job_id
  FOR UPDATE;
  IF retained_claim.outcome = 'FAILED' AND retained_job.failure_detail = target_failure_code THEN
    RETURN 'REPLAYED';
  END IF;
  IF retained_claim.outcome IS NOT NULL OR retained_job.state = 'CANCELLED' THEN
    RAISE EXCEPTION 'Drawpile export failure conflicts with retained outcome'
      USING ERRCODE = '23505';
  END IF;
  UPDATE rockdev.drawing_export_jobs
  SET state = 'FAILED',
      started_at = COALESCE(started_at, pg_catalog.clock_timestamp()),
      completed_at = pg_catalog.clock_timestamp(),
      failure_detail = target_failure_code
  WHERE id = retained_job.id;
  UPDATE rockdev.drawpile_export_worker_claims
  SET outcome = 'FAILED', completed_at = pg_catalog.clock_timestamp()
  WHERE claim_token = target_claim_token;
  INSERT INTO rockdev.drawpile_export_events (
    export_job_id, claim_token, event_type, detail
  ) VALUES (
    retained_job.id,
    target_claim_token,
    'FAILED',
    pg_catalog.jsonb_build_object('failureCode', target_failure_code)
  );
  RETURN 'APPLIED';
END;
$$;

CREATE FUNCTION rockdev.claim_next_drawpile_export_publication(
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
    UPDATE rockdev.drawpile_export_worker_claims
    SET outcome = 'EXPIRED', completed_at = pg_catalog.clock_timestamp()
    WHERE export_job_id = candidate.job_id
      AND phase = 'PUBLISH'
      AND outcome IS NULL
      AND lease_expires_at <= pg_catalog.clock_timestamp()
    RETURNING claim_token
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

CREATE FUNCTION rockdev.complete_drawpile_export_publication(target_claim_token uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  retained_claim rockdev.drawpile_export_worker_claims%ROWTYPE;
BEGIN
  SELECT * INTO retained_claim
  FROM rockdev.drawpile_export_worker_claims
  WHERE claim_token = target_claim_token
  FOR UPDATE;
  IF NOT FOUND OR retained_claim.phase <> 'PUBLISH' THEN
    RAISE EXCEPTION 'Drawpile export publication claim not found' USING ERRCODE = 'P0002';
  END IF;
  IF retained_claim.outcome = 'COMPLETED' THEN
    RETURN 'REPLAYED';
  END IF;
  IF retained_claim.outcome IS NOT NULL OR NOT EXISTS (
    SELECT 1
    FROM rockdev.drawing_export_bundles AS bundle
    JOIN rockdev.drawing_export_artifacts AS artifact
      ON artifact.bundle_id = bundle.id AND artifact.kind = 'PNG'
    JOIN rockdev.drawpile_export_source_publications AS publication
      ON publication.export_artifact_id = artifact.id
    WHERE bundle.export_job_id = retained_claim.export_job_id
      AND publication.source_receipt IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Drawpile export source receipt is not bound' USING ERRCODE = '23514';
  END IF;
  UPDATE rockdev.drawpile_export_worker_claims
  SET outcome = 'COMPLETED', completed_at = pg_catalog.clock_timestamp()
  WHERE claim_token = target_claim_token;
  INSERT INTO rockdev.drawpile_export_events (
    export_job_id, claim_token, event_type, detail
  ) VALUES (
    retained_claim.export_job_id,
    target_claim_token,
    'PUBLICATION_RECEIPTED',
    '{}'::jsonb
  );
  RETURN 'APPLIED';
END;
$$;

REVOKE ALL ON FUNCTION
  rockdev.prevent_drawpile_native_cut_rewrite(),
  rockdev.prevent_drawpile_export_claim_rewrite(),
  rockdev.provision_drawpile_identity_alias_v2(uuid,uuid),
  rockdev.request_drawpile_export(uuid,uuid),
  rockdev.guard_drawpile_export_freeze_outbox(),
  rockdev.claim_next_drawpile_export_freeze(text,integer),
  rockdev.record_drawpile_export_freeze(
    uuid,text,text,text,bigint,text,text,bigint,bigint,bigint,timestamptz
  ),
  rockdev.claim_next_drawpile_export_verification(text,integer),
  rockdev.complete_drawpile_export_verification(uuid,jsonb,jsonb),
  rockdev.fail_drawpile_export_claim(uuid,text),
  rockdev.claim_next_drawpile_export_publication(text,integer),
  rockdev.complete_drawpile_export_publication(uuid)
FROM PUBLIC;

-- Close functions created by earlier pre-release migrations that predated the
-- repository-wide PUBLIC-execute invariant. Runtime callers retain only the
-- explicit grants below and in the preceding role migrations.
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA rockdev FROM PUBLIC;

DO $grant_drawpile_export_lifecycle$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_api') THEN
    GRANT SELECT ON TABLE
      rockdev.drawing_export_job_lines,
      rockdev.drawpile_export_events
    TO rockdev_api;
    GRANT EXECUTE ON FUNCTION
      rockdev.request_drawpile_export(uuid,uuid),
      rockdev.provision_drawpile_identity_alias_v2(uuid,uuid)
    TO rockdev_api;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
    WHERE rolname = 'rockdev_drawpile_export_worker'
  ) THEN
    GRANT USAGE ON SCHEMA rockdev TO rockdev_drawpile_export_worker;
    GRANT EXECUTE ON FUNCTION
      rockdev.claim_next_drawpile_export_freeze(text,integer),
      rockdev.record_drawpile_export_freeze(
        uuid,text,text,text,bigint,text,text,bigint,bigint,bigint,timestamptz
      ),
      rockdev.claim_next_drawpile_export_verification(text,integer),
      rockdev.complete_drawpile_export_verification(uuid,jsonb,jsonb),
      rockdev.fail_drawpile_export_claim(uuid,text),
      rockdev.claim_next_drawpile_export_publication(text,integer),
      rockdev.complete_drawpile_export_publication(uuid)
    TO rockdev_drawpile_export_worker;
  END IF;
END;
$grant_drawpile_export_lifecycle$;

COMMENT ON TABLE rockdev.drawing_export_job_lines IS
  'Immutable exact active semantic line set captured when one Drawpile export is requested.';
COMMENT ON TABLE rockdev.drawpile_export_worker_claims IS
  'Crash-recoverable freeze and verification claims; expired claims are retained, never deleted.';
COMMENT ON TABLE rockdev.drawpile_export_events IS
  'Append-only sanitized Drawpile export lifecycle evidence.';
COMMENT ON FUNCTION rockdev.request_drawpile_export(uuid,uuid) IS
  'Idempotently freezes the exact active line set and queues one durable native history cut.';
COMMENT ON FUNCTION rockdev.record_drawpile_export_freeze(
  uuid,text,text,text,bigint,text,text,bigint,bigint,bigint,timestamptz
) IS
  'Binds the command-agent durable synchronization result; ambiguity never reopens editing.';
COMMENT ON FUNCTION rockdev.complete_drawpile_export_verification(uuid,jsonb,jsonb) IS
  'Atomically binds one verifier-signed bundle, exact line map, and seven immutable artifacts.';
