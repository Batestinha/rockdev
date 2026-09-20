-- Current descriptive metadata is editable; creation and drawing evidence remain immutable.
ALTER TABLE rockdev.topo_lines
  ADD COLUMN fall_zone smallint CHECK (fall_zone BETWEEN 1 AND 3),
  ADD COLUMN crashpad_count bigint CHECK (crashpad_count BETWEEN 1 AND 9007199254740991),
  ADD COLUMN sitpad_count bigint CHECK (sitpad_count BETWEEN 1 AND 9007199254740991),
  ADD COLUMN metadata_revision bigint NOT NULL DEFAULT 1 CHECK (metadata_revision BETWEEN 1 AND 9007199254740991),
  ADD COLUMN pending_rename_id uuid,
  ADD CONSTRAINT topo_line_safety_assessment CHECK (fall_zone IS NOT NULL OR (crashpad_count IS NULL AND sitpad_count IS NULL));

CREATE TABLE rockdev.topo_line_metadata_mutations (
  actor_user_id uuid NOT NULL,
  mutation_id uuid NOT NULL,
  line_id uuid NOT NULL REFERENCES rockdev.topo_lines(id) ON DELETE RESTRICT,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  response_snapshot jsonb NOT NULL CHECK (jsonb_typeof(response_snapshot) = 'object'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (actor_user_id, mutation_id)
);
CREATE TRIGGER topo_line_metadata_mutations_immutable BEFORE UPDATE OR DELETE ON rockdev.topo_line_metadata_mutations
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER topo_line_metadata_mutations_no_truncate BEFORE TRUNCATE ON rockdev.topo_line_metadata_mutations
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE TABLE rockdev.topo_line_rename_jobs (
  id uuid PRIMARY KEY,
  line_id uuid NOT NULL REFERENCES rockdev.topo_lines(id) ON DELETE RESTRICT,
  drawing_document_id uuid NOT NULL REFERENCES rockdev.drawing_documents(id) ON DELETE RESTRICT,
  previous_label text NOT NULL CHECK (length(btrim(previous_label)) BETWEEN 1 AND 120),
  requested_label text NOT NULL CHECK (length(btrim(requested_label)) BETWEEN 1 AND 120),
  metadata_revision bigint NOT NULL CHECK (metadata_revision > 1),
  requested_by uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  state text NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING','APPLIED')),
  applied_at timestamptz,
  receipt jsonb,
  receipt_sha256 text CHECK (receipt_sha256 ~ '^[a-f0-9]{64}$'),
  CHECK ((state = 'PENDING' AND applied_at IS NULL AND receipt IS NULL AND receipt_sha256 IS NULL)
    OR (state = 'APPLIED' AND applied_at IS NOT NULL AND receipt IS NOT NULL AND receipt_sha256 IS NOT NULL))
);
CREATE UNIQUE INDEX topo_line_one_pending_rename ON rockdev.topo_line_rename_jobs(line_id) WHERE state = 'PENDING';
ALTER TABLE rockdev.topo_lines ADD CONSTRAINT topo_line_pending_rename_fk
  FOREIGN KEY (pending_rename_id) REFERENCES rockdev.topo_line_rename_jobs(id) ON DELETE RESTRICT;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT, INSERT ON rockdev.topo_line_metadata_mutations, rockdev.topo_line_rename_jobs TO rockdev_api;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='rockdev_drawpile_worker') THEN
    GRANT SELECT ON rockdev.topo_line_rename_jobs TO rockdev_drawpile_worker;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION rockdev.request_drawpile_export(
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

  -- Completed/requested export replays above preserve their immutable receipt.
  -- New authoring work requires a current, available protected background.
  PERFORM 1
  FROM rockdev.protected_photos AS photo
  JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
  JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
  WHERE photo.id = document.photo_id AND photo.freeze_state = 'FROZEN'
    AND photo.deleted_at IS NULL AND blob.purged_at IS NULL
    AND blob.id = document.background_blob_id AND submission.archived_at IS NULL
    AND rockdev.lock_current_media_boulder(submission.boulder_id)
  FOR UPDATE OF photo, blob, submission;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'drawing background is retired or unavailable' USING ERRCODE = '23514';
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
        OR line.fall_zone IS NULL
        OR line.pending_rename_id IS NOT NULL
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
