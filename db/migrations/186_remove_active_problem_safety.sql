-- The unused fall-zone/pad model is retired from current state. Immutable
-- mutation and promotion evidence remains readable through its historical codec.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM rockdev.topo_lines
    WHERE fall_zone IS NOT NULL OR crashpad_count IS NOT NULL OR sitpad_count IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'cannot retire problem safety while live values exist';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM rockdev.place_promotion_snapshots_v2 snapshot
    LEFT JOIN rockdev.place_catalog_submissions_v2 submission ON submission.snapshot_id=snapshot.id
    WHERE submission.id IS NULL AND jsonb_path_exists(snapshot.canonical_payload, '$.**.safety')
  ) THEN
    RAISE EXCEPTION 'cannot retire problem safety while an unsubmitted safety snapshot exists';
  END IF;
END;
$$;

-- Remove the export dependency before dropping current-state columns.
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
  SELECT * INTO document FROM rockdev.drawing_documents
  WHERE id=target_drawing_document_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'drawing document not found' USING ERRCODE='P0002'; END IF;

  SELECT job.id INTO retained_job_id FROM rockdev.drawing_export_jobs job
  WHERE job.drawing_document_id=document.id ORDER BY job.requested_at,job.id LIMIT 1;
  IF retained_job_id IS NOT NULL THEN
    RETURN QUERY SELECT retained_job_id,true;
    RETURN;
  END IF;

  PERFORM 1
  FROM rockdev.protected_photos photo
  JOIN rockdev.media_blobs blob ON blob.id=photo.blob_id
  JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
  WHERE photo.id=document.photo_id AND photo.freeze_state='FROZEN'
    AND photo.deleted_at IS NULL AND blob.purged_at IS NULL
    AND blob.id=document.background_blob_id AND submission.archived_at IS NULL
    AND rockdev.lock_current_media_boulder(submission.boulder_id)
  FOR UPDATE OF photo,blob,submission;
  IF NOT FOUND THEN RAISE EXCEPTION 'drawing background is retired or unavailable' USING ERRCODE='23514'; END IF;

  IF document.state<>'ACTIVE' OR document.drawpile_session_ulid IS NULL
     OR document.drawpile_photo_layer_id IS NULL OR document.export_freeze_state<>'EDITABLE' THEN
    RAISE EXCEPTION 'drawing document is not exportable' USING ERRCODE='23514';
  END IF;
  SELECT count(*)::integer INTO active_line_count FROM rockdev.topo_lines line
  WHERE line.drawing_document_id=document.id AND line.state='ACTIVE';
  IF active_line_count NOT BETWEEN 1 AND 256 OR EXISTS (
    SELECT 1 FROM rockdev.topo_lines line
    WHERE line.drawing_document_id=document.id AND line.state='ACTIVE'
      AND (line.drawpile_layer_id IS NULL OR line.brush_policy<>'AUTHENTICATED_ROUTE_BRUSH_ONLY'
        OR line.pending_rename_id IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'active Drawpile line set is incomplete' USING ERRCODE='23514';
  END IF;

  retained_job_id:=public.gen_random_uuid();
  request_key:='drawpile-export:'||document.id::text;
  command_key:='drawpile-export:'||retained_job_id::text;
  INSERT INTO rockdev.drawing_export_jobs(id,drawing_document_id,idempotency_key,requested_by)
  VALUES(retained_job_id,document.id,request_key,target_actor_user_id);
  INSERT INTO rockdev.drawing_export_job_lines(
    export_job_id,line_id,semantic_layer_id,drawpile_layer_id,stable_code,layer_name,brush_policy)
  SELECT retained_job_id,line.id,line.semantic_layer_id,line.drawpile_layer_id,line.stable_code,
    rockdev.drawpile_route_layer_name(line.stable_code,line.label),line.brush_policy
  FROM rockdev.topo_lines line
  WHERE line.drawing_document_id=document.id AND line.state='ACTIVE'
  ORDER BY line.stable_code,line.id;
  UPDATE rockdev.drawing_documents SET export_freeze_state='FREEZING',
    export_lease_job_id=retained_job_id,export_lease_expires_at='infinity'::timestamptz
  WHERE id=document.id;
  INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
  VALUES('drawpile.export.freeze',document.id,pg_catalog.jsonb_build_object(
    'drawingDocumentId',document.id,'exportJobId',retained_job_id,
    'drawpileSessionUlid',document.drawpile_session_ulid,'idempotencyKey',command_key));
  INSERT INTO rockdev.drawpile_export_events(export_job_id,event_type,detail)
  VALUES(retained_job_id,'REQUESTED',pg_catalog.jsonb_build_object(
    'actorUserId',target_actor_user_id,'activeLineCount',active_line_count,'idempotencyKey',request_key));
  INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
  VALUES(target_actor_user_id,'drawpile.export.requested','drawing.export',retained_job_id::text,
    pg_catalog.jsonb_build_object('drawingDocumentId',document.id,'activeLineCount',active_line_count));
  RETURN QUERY SELECT retained_job_id,false;
END;
$$;

ALTER TABLE rockdev.topo_lines
  DROP CONSTRAINT topo_line_safety_assessment,
  DROP COLUMN fall_zone,
  DROP COLUMN crashpad_count,
  DROP COLUMN sitpad_count;
