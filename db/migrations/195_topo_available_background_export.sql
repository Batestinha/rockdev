-- Migration 191 retired photo freezing as an editing lifecycle mechanism.
-- Export admission therefore checks immutable background identity and current
-- retention state, rather than requiring the obsolete FROZEN marker.

-- The retained provisioning completion guard predates migration 191 and still
-- verifies the short provisioning freeze. Keep that freeze only until the
-- native session and PHOTO layer are durably acknowledged, then restore the
-- photo to AVAILABLE. Existing in-flight provisioning rows are repaired
-- forward before the wrapper is installed.
UPDATE rockdev.protected_photos photo
SET freeze_state='FROZEN',frozen_at=coalesce(frozen_at,clock_timestamp())
FROM rockdev.drawing_documents document
WHERE document.photo_id=photo.id AND document.state='PENDING_PROVISION';

CREATE OR REPLACE FUNCTION rockdev.start_topo(
  target_photo_id uuid,
  actor_user_id uuid,
  expected_background_pixel_sha256 text
) RETURNS uuid
LANGUAGE plpgsql
AS $$
BEGIN
  RETURN rockdev.start_topo_legacy_evidence(
    target_photo_id,actor_user_id,expected_background_pixel_sha256
  );
END;
$$;

ALTER FUNCTION rockdev.complete_drawpile_document_provision(
  bigint,text,text,integer,text,uuid,text,bigint,jsonb
) RENAME TO complete_drawpile_document_provision_legacy_evidence;

CREATE FUNCTION rockdev.complete_drawpile_document_provision(
  target_outbox_id bigint,
  target_idempotency_key text,
  target_payload_sha256 text,
  target_attempt integer,
  target_worker_instance_id text,
  target_claim_token uuid,
  target_session_ulid text,
  target_photo_layer_id bigint,
  target_result_payload jsonb
)
RETURNS TABLE (
  completion_outcome rockdev.drawpile_command_completion_outcome,
  failure_code rockdev.drawpile_command_failure_code
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=pg_catalog
AS $$
BEGIN
  RETURN QUERY SELECT * FROM rockdev.complete_drawpile_document_provision_legacy_evidence(
    target_outbox_id,target_idempotency_key,target_payload_sha256,target_attempt,
    target_worker_instance_id,target_claim_token,target_session_ulid,
    target_photo_layer_id,target_result_payload
  );
  UPDATE rockdev.protected_photos photo
  SET freeze_state='AVAILABLE',frozen_at=NULL
  FROM rockdev.drawing_documents document,rockdev.outbox queued
  WHERE queued.id=target_outbox_id AND document.id=queued.aggregate_id
    AND document.photo_id=photo.id AND document.state='ACTIVE';
END;
$$;

ALTER FUNCTION rockdev.complete_drawpile_route_layer(
  bigint,text,text,integer,text,uuid,uuid,text,bigint,jsonb
) RENAME TO complete_drawpile_route_layer_legacy_evidence;

CREATE FUNCTION rockdev.complete_drawpile_route_layer(
  target_outbox_id bigint,target_idempotency_key text,target_payload_sha256 text,
  target_attempt integer,target_worker_instance_id text,target_claim_token uuid,
  target_line_id uuid,target_session_ulid text,target_drawpile_layer_id bigint,
  target_result_payload jsonb
)
RETURNS TABLE (
  completion_outcome rockdev.drawpile_command_completion_outcome,
  failure_code rockdev.drawpile_command_failure_code
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE target_photo_id uuid;
BEGIN
  SELECT document.photo_id INTO STRICT target_photo_id
  FROM rockdev.outbox queued
  JOIN rockdev.drawing_documents document ON document.id=queued.aggregate_id
  WHERE queued.id=target_outbox_id
  FOR UPDATE OF queued,document;
  UPDATE rockdev.protected_photos SET freeze_state='FROZEN',
    frozen_at=coalesce(frozen_at,clock_timestamp()) WHERE id=target_photo_id;
  RETURN QUERY SELECT * FROM rockdev.complete_drawpile_route_layer_legacy_evidence(
    target_outbox_id,target_idempotency_key,target_payload_sha256,target_attempt,
    target_worker_instance_id,target_claim_token,target_line_id,target_session_ulid,
    target_drawpile_layer_id,target_result_payload
  );
  UPDATE rockdev.protected_photos SET freeze_state='AVAILABLE',frozen_at=NULL
  WHERE id=target_photo_id;
END;
$$;

ALTER FUNCTION rockdev.complete_drawpile_topo_contribution(
  bigint,text,text,integer,text,uuid,uuid,bigint,jsonb
) RENAME TO complete_drawpile_topo_contribution_legacy_evidence;

CREATE FUNCTION rockdev.complete_drawpile_topo_contribution(
  target_outbox_id bigint,target_idempotency_key text,target_payload_sha256 text,
  target_attempt integer,target_worker_instance_id text,target_claim_token uuid,
  target_contribution_id uuid,target_drawpile_layer_id bigint,target_result_payload jsonb
)
RETURNS TABLE (
  completion_outcome rockdev.drawpile_command_completion_outcome,
  failure_code rockdev.drawpile_command_failure_code
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE target_photo_id uuid;
BEGIN
  SELECT document.photo_id INTO STRICT target_photo_id
  FROM rockdev.outbox queued
  JOIN rockdev.drawing_documents document ON document.id=queued.aggregate_id
  WHERE queued.id=target_outbox_id
  FOR UPDATE OF queued,document;
  UPDATE rockdev.protected_photos SET freeze_state='FROZEN',
    frozen_at=coalesce(frozen_at,clock_timestamp()) WHERE id=target_photo_id;
  RETURN QUERY SELECT * FROM rockdev.complete_drawpile_topo_contribution_legacy_evidence(
    target_outbox_id,target_idempotency_key,target_payload_sha256,target_attempt,
    target_worker_instance_id,target_claim_token,target_contribution_id,
    target_drawpile_layer_id,target_result_payload
  );
  UPDATE rockdev.protected_photos SET freeze_state='AVAILABLE',frozen_at=NULL
  WHERE id=target_photo_id;
END;
$$;

REVOKE ALL ON FUNCTION rockdev.complete_drawpile_document_provision(
  bigint,text,text,integer,text,uuid,text,bigint,jsonb
) FROM PUBLIC;
REVOKE ALL ON FUNCTION rockdev.complete_drawpile_route_layer(
  bigint,text,text,integer,text,uuid,uuid,text,bigint,jsonb
) FROM PUBLIC;
REVOKE ALL ON FUNCTION rockdev.complete_drawpile_topo_contribution(
  bigint,text,text,integer,text,uuid,uuid,bigint,jsonb
) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='rockdev_drawpile_worker') THEN
    GRANT EXECUTE ON FUNCTION rockdev.complete_drawpile_document_provision(
      bigint,text,text,integer,text,uuid,text,bigint,jsonb
    ) TO rockdev_drawpile_worker;
    GRANT EXECUTE ON FUNCTION rockdev.complete_drawpile_route_layer(
      bigint,text,text,integer,text,uuid,uuid,text,bigint,jsonb
    ) TO rockdev_drawpile_worker;
    GRANT EXECUTE ON FUNCTION rockdev.complete_drawpile_topo_contribution(
      bigint,text,text,integer,text,uuid,uuid,bigint,jsonb
    ) TO rockdev_drawpile_worker;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT EXECUTE ON FUNCTION rockdev.start_topo(uuid,uuid,text) TO rockdev_api;
  END IF;
END;
$$;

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
  WHERE photo.id=document.photo_id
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
