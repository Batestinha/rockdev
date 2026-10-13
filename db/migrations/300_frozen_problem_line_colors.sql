-- Freeze new export colors with the line mapping. Existing frozen exports retain
-- their original replay behavior and immutable presentation evidence.
ALTER TABLE rockdev.drawing_export_job_lines ADD COLUMN line_color text
  CHECK (line_color IN ('#2204ff','#bb0000','#ff00e3','#fab500'));
CREATE FUNCTION rockdev.freeze_export_problem_line_color() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,rockdev AS $$
BEGIN
  SELECT line.line_color INTO STRICT NEW.line_color
  FROM rockdev.topo_lines line WHERE line.id=NEW.line_id;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION rockdev.freeze_export_problem_line_color() FROM PUBLIC;
CREATE TRIGGER freeze_export_problem_line_color
  BEFORE INSERT ON rockdev.drawing_export_job_lines
  FOR EACH ROW EXECUTE FUNCTION rockdev.freeze_export_problem_line_color();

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
        pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
          'lineId', frozen.line_id,
          'semanticLayerId', frozen.semantic_layer_id,
          'drawpileLayerId', frozen.drawpile_layer_id,
          'stableCode', frozen.stable_code,
          'layerName', frozen.layer_name,
          'brushPolicy', frozen.brush_policy,
          'lineColor', frozen.line_color
        )) ORDER BY frozen.drawpile_layer_id
      )
      FROM rockdev.drawing_export_job_lines AS frozen
      WHERE frozen.export_job_id = candidate.job_id
    );
END;
$$;

