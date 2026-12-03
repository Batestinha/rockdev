-- 423 accepted a verified cut requested before recovery observed the failure.
-- Keep the original recording reference and allow one further, separately
-- witnessed generation after a rejected first replay.
ALTER TABLE rockdev.topo_line_contributions
  ADD COLUMN source_reset_predecessor_id uuid REFERENCES rockdev.topo_line_contributions(id),
  ADD CONSTRAINT source_reset_predecessor_shape CHECK (
    source_reset_predecessor_id IS NULL OR
    (source_reset_replay_of IS NOT NULL AND source_reset_predecessor_id<>source_reset_replay_of
      AND source_reset_predecessor_id<>id)),
  DROP CONSTRAINT topo_line_contributions_source_reset_replay_of_key;
CREATE UNIQUE INDEX topo_contribution_reset_successor
  ON rockdev.topo_line_contributions((coalesce(source_reset_predecessor_id,source_reset_replay_of)))
  WHERE source_reset_replay_of IS NOT NULL;
DROP INDEX rockdev.topo_contribution_source_reset_pending;
CREATE INDEX topo_contribution_source_reset_pending
  ON rockdev.topo_line_contributions(id)
  WHERE source_import AND state='REJECTED' AND rejection_code='agent_rejected_session_reset_conflict';
CREATE TRIGGER source_reset_predecessor_immutable
  BEFORE UPDATE OF source_reset_predecessor_id ON rockdev.topo_line_contributions
  FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE UNIQUE INDEX source_topo_live_reset_request
  ON rockdev.outbox((payload->>'idempotencyKey'))
  WHERE topic='drawing.revision.reconcile' AND payload->>'idempotencyKey' LIKE 'drawing-revision:source-reset-live:%';

CREATE FUNCTION rockdev.source_topo_reset_failure(contribution_id uuid)
RETURNS TABLE(event_id bigint,rejected_at timestamptz)
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT event.id,greatest(control.terminal_at,event.occurred_at)
  FROM rockdev.topo_line_contributions failed
  JOIN rockdev.topo_lines line ON line.id=failed.line_id
  JOIN rockdev.adapter_command_executions execution ON execution.idempotency_key='drawpile-contribution:'||failed.id::text
  JOIN rockdev.drawpile_command_controls control ON control.idempotency_key=execution.idempotency_key
  JOIN rockdev.drawpile_command_events event ON event.idempotency_key=execution.idempotency_key
    AND event.claim_token=control.current_claim_token AND event.attempt=control.current_attempt
    AND event.worker_instance_id=control.current_worker_instance_id
  JOIN rockdev.outbox outbox ON outbox.id=execution.outbox_id
  WHERE failed.id=contribution_id AND failed.source_import AND failed.state='REJECTED'
    AND failed.drawpile_layer_id IS NULL AND failed.rejection_code='agent_rejected_session_reset_conflict'
    AND execution.adapter_key='drawpile' AND execution.aggregate_id=failed.id
    AND execution.command_topic='drawpile.topo_contribution.replay' AND execution.state='FAILED'
    AND execution.last_error=failed.rejection_code AND execution.result_payload IS NULL
    AND execution.attempts=control.current_attempt AND control.terminal AND control.terminal_at IS NOT NULL
    AND event.kind='FAILED' AND event.terminal AND event.failure_code='agent_rejected_session_reset_conflict'
    AND outbox.topic=execution.command_topic AND outbox.aggregate_id=failed.id
    AND outbox.payload->>'idempotencyKey'=execution.idempotency_key
    AND outbox.payload->>'contributionId'=failed.id::text AND outbox.payload->>'lineId'=line.id::text
    AND outbox.payload->>'drawingDocumentId'=line.drawing_document_id::text
    AND execution.payload_sha256=encode(public.digest(convert_to(outbox.payload::text,'UTF8'),'sha256'),'hex')
$$;
REVOKE ALL ON FUNCTION rockdev.source_topo_reset_failure(uuid) FROM PUBLIC;

CREATE FUNCTION rockdev.source_topo_live_cut_status(target_contribution uuid, target_revision uuid)
RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT coalesce((
    SELECT CASE
      WHEN cut.cut_session_ulid IS DISTINCT FROM failed.base_session_ulid
        OR cut.cut_session_ulid IS DISTINCT FROM document.drawpile_session_ulid
        OR cut.cut_history_position<failed.base_history_position THEN 'live_cut_session_or_history_changed'
      WHEN EXISTS (SELECT 1 FROM rockdev.topo_line_contributions prior
        WHERE prior.line_id=line.id AND prior.base_reset_start_id=cut.cut_reset_start_id) THEN 'live_cut_generation_already_used'
      WHEN NOT cut.verification_result @> '{"exactPrefixVerified":true,"activeLineMappingVerified":true,
        "routeBrushPolicyVerified":true,"photoLayerBottomVerified":true}' THEN 'live_cut_verification_incomplete'
      WHEN cut.verification_result#>>'{background,canonicalPixelSha256}' IS DISTINCT FROM failed.background_pixel_sha256
        OR cut.verification_result#>>'{background,blobSha256}' IS DISTINCT FROM blob.sha256
        OR cut.verification_result#>>'{background,photoLayerId}' IS DISTINCT FROM document.drawpile_photo_layer_id::text
        OR failed.background_pixel_sha256 IS DISTINCT FROM document.background_pixel_sha256 THEN 'live_cut_background_changed'
      WHEN jsonb_typeof(cut.verification_result#>ARRAY['activeLinePixelCounts',line.id::text])
        IS DISTINCT FROM 'number' THEN 'live_cut_layer_pixels_unverified'
      WHEN cut.verification_result#>ARRAY['activeLinePixelCounts',line.id::text]<>'0'::jsonb THEN 'live_cut_target_layer_nonempty'
      WHEN (SELECT count(*) FROM jsonb_array_elements(cut.active_line_mapping) mapping
        WHERE mapping->>'problemId'=line.id::text OR mapping->>'semanticLayerId'=line.semantic_layer_id::text
           OR mapping->>'drawpileLayerId'=line.drawpile_layer_id::text)<>1
        OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(cut.active_line_mapping) mapping
          WHERE mapping->>'problemId'=line.id::text AND mapping->>'semanticLayerId'=line.semantic_layer_id::text
            AND mapping->>'drawpileLayerId'=line.drawpile_layer_id::text AND mapping->>'stableCode'=line.stable_code
            AND mapping->>'metadataRevision'=line.metadata_revision::text) THEN 'live_cut_layer_mapping_changed'
      ELSE 'verified_empty' END
    FROM rockdev.topo_line_contributions failed
    CROSS JOIN LATERAL rockdev.source_topo_reset_failure(failed.id) rejection
    JOIN rockdev.topo_lines line ON line.id=failed.line_id
    JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
    JOIN rockdev.media_blobs blob ON blob.id=document.background_blob_id
    JOIN rockdev.drawing_revisions cut ON cut.id=target_revision AND cut.drawing_document_id=document.id
    JOIN rockdev.drawing_revision_attempts attempt ON attempt.drawing_document_id=document.id
      AND attempt.reserved_revision_number=cut.revision_number AND attempt.request_sha256=cut.snapshot_sha256
      AND attempt.state='SUCCEEDED'
    JOIN rockdev.outbox request ON request.id=attempt.outbox_id AND request.aggregate_id=document.id
      AND request.topic='drawing.revision.reconcile' AND request.settlement='DELIVERED'
      AND request.payload->>'idempotencyKey'='drawing-revision:source-reset-live:'||failed.id::text||':'||rejection.event_id::text
      AND request.payload->>'drawingDocumentId'=document.id::text AND request.payload->>'reason'='OFFLINE_MARKUP_BASE'
    WHERE failed.id=target_contribution AND cut.id=document.latest_verified_revision_id
      AND request.created_at>rejection.rejected_at AND attempt.created_at>=request.created_at
      AND request.created_at>=statement_timestamp()-interval '30 minutes'
      -- The revision worker serializes its request time through a JS Date.
      AND cut.requested_at=date_trunc('milliseconds',request.created_at)
      AND cut.verified AND cut.verified_at>=cut.requested_at AND cut.created_at>=request.created_at
      AND attempt.request_snapshot#>>'{request,idempotencyKey}'=request.payload->>'idempotencyKey'
      AND attempt.request_snapshot#>>'{request,drawingDocumentId}'=document.id::text
      AND attempt.request_snapshot#>>'{request,drawpileSessionUlid}'=cut.cut_session_ulid
  ),'live_cut_not_bound_to_recovery_request')
$$;
REVOKE ALL ON FUNCTION rockdev.source_topo_live_cut_status(uuid,uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION rockdev.source_topo_reset_cut(target_contribution uuid, target_revision uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT rockdev.source_topo_live_cut_status(target_contribution,target_revision)='verified_empty'
$$;

CREATE FUNCTION rockdev.source_topo_reset_line_current(target uuid,original uuid,predecessor uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT EXISTS (
    SELECT 1 FROM rockdev.topo_lines line
    JOIN rockdev.source_topo_import_lines input ON input.operation_id=line.mutation_id
      AND input.line_id=line.id AND input.contribution_id=coalesce(predecessor,original)
    WHERE line.id=target AND line.state='ACTIVE' AND line.archived_at IS NULL AND line.climbing_archived_at IS NULL
      AND line.drawpile_layer_id IS NOT NULL AND line.pending_rename_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM rockdev.topo_editor_leases WHERE topo_line_id=line.id)
      AND NOT EXISTS (SELECT 1 FROM rockdev.topo_line_contributions other
        WHERE other.line_id=line.id AND other.id<>original AND other.id IS DISTINCT FROM predecessor)
      AND EXISTS (SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND (NOT configured OR EXISTS (
        SELECT 1 FROM rockdev.climbing_cache owner
        WHERE owner.id=line.canonical_problem_id AND owner.available AND owner.record->>'stage' IS DISTINCT FROM 'ARCHIVED'
          AND (input.source_problem_id::text=owner.id OR input.source_problem_id::text=ANY(owner.aliases)))))
  )
$$;
REVOKE ALL ON FUNCTION rockdev.source_topo_reset_line_current(uuid,uuid,uuid) FROM PUBLIC;

-- The original recording pointer stays stable for the claim, provider,
-- completion, and evidence/export queries installed by 423.
CREATE OR REPLACE FUNCTION rockdev.guard_source_topo_reset_replay() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM rockdev.topo_line_contributions original
    JOIN rockdev.topo_line_contributions failed ON failed.id=coalesce(NEW.source_reset_predecessor_id,original.id)
    JOIN rockdev.topo_lines line ON line.id=original.line_id
    JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
    JOIN rockdev.source_topo_import_lines input ON input.operation_id=line.mutation_id
      AND input.line_id=line.id AND input.contribution_id=failed.id
    JOIN rockdev.source_topo_imports job ON job.id=input.import_id AND job.photo_id=document.photo_id
    JOIN rockdev.drawing_revisions cut ON cut.id=NEW.source_reset_revision_id
    WHERE original.id=NEW.source_reset_replay_of AND original.source_reset_replay_of IS NULL
      AND original.source_import AND original.state='REJECTED' AND original.drawpile_layer_id IS NULL
      AND original.rejection_code='agent_rejected_session_reset_conflict'
      AND original.actor_user_id='5f1c6a10-2b7e-4c3a-9d41-7a0e3c5b1f01'
      AND original.actor_user_id=line.created_by AND original.journal_operation_id=input.operation_id
      AND failed.line_id=line.id AND failed.source_reset_predecessor_id IS NULL
      AND (failed.id=original.id OR failed.source_reset_replay_of=original.id)
      AND failed.actor_user_id=original.actor_user_id AND failed.journal_operation_id=original.journal_operation_id
      AND failed.device_id=original.device_id AND failed.recording_sha256=original.recording_sha256
      AND failed.background_pixel_sha256=original.background_pixel_sha256
      AND document.state='ACTIVE' AND document.archived_at IS NULL AND document.export_freeze_state='EDITABLE'
      AND NEW.line_id=line.id AND NEW.journal_operation_id=original.journal_operation_id
      AND NEW.actor_user_id=original.actor_user_id AND NEW.device_id=original.device_id
      AND NEW.recording_sha256=original.recording_sha256 AND NEW.background_pixel_sha256=original.background_pixel_sha256
      AND NEW.base_session_ulid=cut.cut_session_ulid AND NEW.base_reset_start_id=cut.cut_reset_start_id
      AND NEW.base_history_position=cut.cut_history_position AND NEW.state='LAYER_PENDING'
      AND rockdev.source_topo_reset_line_current(line.id,original.id,NEW.source_reset_predecessor_id)
      AND rockdev.source_topo_reset_cut(failed.id,cut.id)
  ) THEN RAISE EXCEPTION 'Source reset replay must retain its source recording and fresh verified empty base'; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION rockdev.advance_source_topo_reset_replays() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE target record; cut rockdev.drawing_revisions%ROWTYPE; recovery uuid; refresh_key text; refusal text; cut_status text;
BEGIN
  FOR target IN
    SELECT failed.*,line.drawing_document_id,document.latest_verified_revision_id,rejection.*,
      job.completed_at previous_completed_at,job.failure_code previous_failure_code,job.id import_id,
      requested.id request_id,requested.settlement,requested.expired request_expired,
      pending.expired pending_expired,submission.boulder_id,
      (submission.archived_at IS NULL AND photo.deleted_at IS NULL AND blob.purged_at IS NULL
        AND document.state='ACTIVE' AND document.archived_at IS NULL AND document.export_freeze_state='EDITABLE'
        AND document.drawpile_session_ulid=failed.base_session_ulid
        AND document.background_pixel_sha256=failed.background_pixel_sha256) available
    FROM rockdev.topo_line_contributions failed
    JOIN rockdev.topo_lines line ON line.id=failed.line_id
    JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
    JOIN rockdev.source_topo_import_lines input ON input.operation_id=line.mutation_id
      AND input.line_id=line.id AND input.contribution_id=failed.id
    JOIN rockdev.source_topo_imports job ON job.id=input.import_id AND job.photo_id=document.photo_id
    JOIN rockdev.protected_photos photo ON photo.id=document.photo_id
    JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
    JOIN rockdev.media_blobs blob ON blob.id=document.background_blob_id
    CROSS JOIN LATERAL rockdev.source_topo_reset_failure(failed.id) rejection
    LEFT JOIN LATERAL (
      SELECT o.id,o.settlement,o.created_at<statement_timestamp()-interval '30 minutes' expired
      FROM rockdev.outbox o WHERE o.topic='drawing.revision.reconcile' AND o.aggregate_id=document.id
        AND o.payload->>'idempotencyKey'='drawing-revision:source-reset-live:'||failed.id::text||':'||rejection.event_id::text
    ) requested ON true
    LEFT JOIN LATERAL (
      SELECT greatest(o.created_at,rejection.rejected_at)<statement_timestamp()-interval '30 minutes' expired
      FROM rockdev.outbox o WHERE o.topic='drawing.revision.reconcile' AND o.aggregate_id=document.id
        AND o.delivered_at IS NULL AND o.settled_at IS NULL
      ORDER BY o.id LIMIT 1
    ) pending ON true
    WHERE failed.source_import AND failed.state='REJECTED' AND failed.rejection_code='agent_rejected_session_reset_conflict'
      AND failed.actor_user_id='5f1c6a10-2b7e-4c3a-9d41-7a0e3c5b1f01'
      AND failed.actor_user_id=line.created_by AND failed.journal_operation_id=input.operation_id
      AND (job.state='PENDING' OR (job.state='FAILED' AND job.failure_code=failed.rejection_code))
      AND EXISTS (SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND
        (NOT configured OR (ready AND refreshed_at>statement_timestamp()-interval '60 seconds')))
      -- Healthy waiting rows must never take locks or consume LIMIT.
      AND (failed.source_reset_predecessor_id IS NOT NULL OR requested.settlement IS NOT NULL
        OR requested.expired OR pending.expired OR (requested.id IS NULL AND pending.expired IS NULL))
      AND NOT EXISTS (SELECT 1 FROM rockdev.audit_events audit WHERE audit.target_type='topo_line_contribution'
        AND audit.target_id=failed.id::text AND audit.action='source_topo_import.reset_replay_held'
        AND audit.detail->>'policy'='2')
    ORDER BY rejection.rejected_at,failed.id LIMIT 5 FOR UPDATE OF line,document,input,job SKIP LOCKED
  LOOP
    refusal:=NULL;
    cut_status:=NULL;
    refresh_key:='drawing-revision:source-reset-live:'||target.id::text||':'||target.event_id::text;
    SELECT * INTO cut FROM rockdev.drawing_revisions WHERE id=target.latest_verified_revision_id;
    IF target.source_reset_predecessor_id IS NOT NULL THEN
      refusal:='reset_replay_limit_reached';
    ELSIF target.available IS NOT TRUE THEN
      refusal:='drawing_unavailable';
    ELSE
      BEGIN
        IF rockdev.lock_current_media_boulder(target.boulder_id) IS NOT TRUE THEN
          refusal:='drawing_unavailable';
        END IF;
      EXCEPTION WHEN object_not_in_prerequisite_state THEN
        CONTINUE;
      END;
    END IF;
    IF refusal IS NULL THEN
      IF NOT rockdev.source_topo_reset_line_current(target.line_id,coalesce(target.source_reset_replay_of,target.id),
        CASE WHEN target.source_reset_replay_of IS NOT NULL THEN target.id END) THEN
        refusal:='line_has_other_work_or_owner_changed';
      ELSIF target.request_expired THEN
        refusal:='live_cut_wait_expired';
      ELSIF target.settlement='DELIVERED' THEN
        cut_status:=rockdev.source_topo_live_cut_status(target.id,cut.id);
      END IF;
    END IF;
    IF refusal IS NULL THEN
      IF cut_status='verified_empty' THEN
        recovery:=public.gen_random_uuid();
        INSERT INTO rockdev.topo_line_contributions
          (id,line_id,actor_user_id,device_id,journal_operation_id,base_session_ulid,base_reset_start_id,base_history_position,
            background_pixel_sha256,recording_sha256,state,source_import,source_reset_replay_of,source_reset_revision_id,
            source_reset_predecessor_id)
        VALUES(recovery,target.line_id,target.actor_user_id,target.device_id,target.journal_operation_id,cut.cut_session_ulid,
          cut.cut_reset_start_id,cut.cut_history_position,target.background_pixel_sha256,target.recording_sha256,
          'LAYER_PENDING',true,coalesce(target.source_reset_replay_of,target.id),cut.id,
          CASE WHEN target.source_reset_replay_of IS NOT NULL THEN target.id END);
        INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
        VALUES('drawpile.topo_contribution.replay',recovery,jsonb_build_object('drawingDocumentId',target.drawing_document_id,
          'lineId',target.line_id,'contributionId',recovery,'idempotencyKey','drawpile-contribution:'||recovery::text));
        WITH linked AS (
          UPDATE rockdev.source_topo_import_lines SET contribution_id=recovery
          WHERE line_id=target.line_id AND contribution_id=target.id RETURNING import_id
        ) UPDATE rockdev.source_topo_imports job SET state='PENDING',failure_code=NULL,completed_at=NULL
          WHERE job.id IN (SELECT import_id FROM linked) AND job.state='FAILED' AND job.failure_code=target.rejection_code;
        INSERT INTO rockdev.audit_events(actor_service,action,target_type,target_id,detail)
        VALUES('source-topo-importer','source_topo_import.reset_replayed','source_topo_import',target.import_id::text,
          jsonb_build_object('previousContributionId',target.id,'replayContributionId',recovery,'baseRevisionId',cut.id,
            'rejectionEventId',target.event_id,'revisionRequestId',target.request_id,'resetStartId',cut.cut_reset_start_id,
            'previousFailureCode',target.previous_failure_code,'previousCompletedAt',target.previous_completed_at));
      ELSIF cut_status IS NOT NULL THEN
        refusal:=cut_status;
      ELSIF target.settlement IS NOT NULL THEN
        refusal:='live_cut_request_failed';
      ELSIF target.pending_expired THEN
        refusal:='live_cut_wait_expired';
      ELSE
        INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
        SELECT 'drawing.revision.reconcile',target.drawing_document_id,jsonb_build_object('drawingDocumentId',target.drawing_document_id,
          'requestedBy',target.actor_user_id,'reason','OFFLINE_MARKUP_BASE','idempotencyKey',refresh_key)
        WHERE NOT EXISTS (SELECT 1 FROM rockdev.outbox WHERE topic='drawing.revision.reconcile'
          AND aggregate_id=target.drawing_document_id AND delivered_at IS NULL AND settled_at IS NULL)
        ON CONFLICT DO NOTHING;
      END IF;
    END IF;
    IF refusal IS NOT NULL THEN
      INSERT INTO rockdev.audit_events(actor_service,action,target_type,target_id,detail)
      VALUES('source-topo-importer','source_topo_import.reset_replay_held','topo_line_contribution',target.id::text,
        jsonb_build_object('policy',2,'importId',target.import_id,'reason',refusal,'baseRevisionId',cut.id,
          'rejectionEventId',target.event_id,'revisionRequestId',target.request_id));
    END IF;
  END LOOP;
END $$;
