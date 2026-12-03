-- A reset rejection proves the command stopped before sending ink. Retain the
-- original terminal command and journal, and allow one separately keyed replay
-- of those same bytes against an independently verified, empty route layer.
ALTER TABLE rockdev.topo_line_contributions
  ADD COLUMN source_reset_replay_of uuid UNIQUE REFERENCES rockdev.topo_line_contributions(id),
  ADD COLUMN source_reset_revision_id uuid REFERENCES rockdev.drawing_revisions(id),
  ADD CONSTRAINT source_reset_replay_shape CHECK (
    (source_reset_replay_of IS NULL AND source_reset_revision_id IS NULL) OR
    (source_import AND journal_operation_id IS NOT NULL AND source_reset_replay_of IS NOT NULL
      AND source_reset_revision_id IS NOT NULL AND source_reset_replay_of<>id));

DO $migration$
DECLARE old_unique text;
BEGIN
  SELECT conname INTO STRICT old_unique FROM pg_constraint
  WHERE conrelid='rockdev.topo_line_contributions'::regclass
    AND pg_get_constraintdef(oid)='UNIQUE (line_id, actor_user_id, device_id, recording_sha256)';
  EXECUTE format('ALTER TABLE rockdev.topo_line_contributions DROP CONSTRAINT %I',old_unique);
END $migration$;
CREATE UNIQUE INDEX topo_contribution_original_recording
  ON rockdev.topo_line_contributions(line_id,actor_user_id,device_id,recording_sha256)
  WHERE source_reset_replay_of IS NULL;
CREATE INDEX topo_contribution_source_reset_pending
  ON rockdev.topo_line_contributions(id)
  WHERE source_import AND state='REJECTED' AND rejection_code='agent_rejected_session_reset_conflict'
    AND source_reset_replay_of IS NULL;
CREATE TRIGGER source_reset_replay_basis_immutable
  BEFORE UPDATE OF source_reset_replay_of,source_reset_revision_id ON rockdev.topo_line_contributions
  FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE FUNCTION rockdev.source_topo_reset_cut(target_contribution uuid, target_revision uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT EXISTS (
    SELECT 1 FROM rockdev.topo_line_contributions original
    JOIN rockdev.topo_lines line ON line.id=original.line_id
    JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
    JOIN rockdev.media_blobs blob ON blob.id=document.background_blob_id
    JOIN rockdev.drawing_revisions cut ON cut.id=target_revision AND cut.drawing_document_id=document.id
    JOIN rockdev.drawpile_command_controls control ON control.idempotency_key='drawpile-contribution:'||original.id::text
    WHERE original.id=target_contribution AND cut.id=document.latest_verified_revision_id
      AND cut.verified AND cut.verified_at>=control.terminal_at
      AND cut.cut_session_ulid=original.base_session_ulid AND cut.cut_session_ulid=document.drawpile_session_ulid
      AND cut.cut_reset_start_id<>original.base_reset_start_id
      AND cut.cut_history_position>=original.base_history_position
      AND cut.verification_result @> '{"exactPrefixVerified":true,"activeLineMappingVerified":true,
        "routeBrushPolicyVerified":true,"photoLayerBottomVerified":true}'
      AND cut.verification_result#>>'{background,canonicalPixelSha256}'=original.background_pixel_sha256
      AND cut.verification_result#>>'{background,blobSha256}'=blob.sha256
      AND original.background_pixel_sha256=document.background_pixel_sha256
      AND cut.verification_result#>ARRAY['activeLinePixelCounts',line.id::text]='0'::jsonb
      AND (SELECT count(*) FROM jsonb_array_elements(cut.active_line_mapping) mapping
        WHERE mapping->>'problemId'=line.id::text AND mapping->>'semanticLayerId'=line.semantic_layer_id::text
          AND mapping->>'drawpileLayerId'=line.drawpile_layer_id::text AND mapping->>'stableCode'=line.stable_code
          AND mapping->>'metadataRevision'=line.metadata_revision::text)=1
  )
$$;
REVOKE ALL ON FUNCTION rockdev.source_topo_reset_cut(uuid,uuid) FROM PUBLIC;

CREATE FUNCTION rockdev.guard_source_topo_reset_replay() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM rockdev.topo_line_contributions original
    JOIN rockdev.topo_lines line ON line.id=original.line_id
    JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
    JOIN rockdev.source_topo_import_lines input ON input.operation_id=line.mutation_id
      AND input.line_id=line.id AND input.contribution_id=original.id
    JOIN rockdev.source_topo_imports job ON job.id=input.import_id AND job.photo_id=document.photo_id
    JOIN rockdev.drawing_revisions cut ON cut.id=NEW.source_reset_revision_id
    WHERE original.id=NEW.source_reset_replay_of AND original.source_reset_replay_of IS NULL
      AND original.state='REJECTED' AND original.rejection_code='agent_rejected_session_reset_conflict'
      AND original.source_import AND original.drawpile_layer_id IS NULL
      AND original.actor_user_id='5f1c6a10-2b7e-4c3a-9d41-7a0e3c5b1f01'
      AND original.actor_user_id=line.created_by AND original.journal_operation_id=input.operation_id
      AND line.state='ACTIVE' AND line.archived_at IS NULL AND line.climbing_archived_at IS NULL
      AND line.drawpile_layer_id IS NOT NULL AND line.pending_rename_id IS NULL
      AND document.state='ACTIVE' AND document.archived_at IS NULL AND document.export_freeze_state='EDITABLE'
      AND NOT EXISTS (SELECT 1 FROM rockdev.topo_editor_leases WHERE topo_line_id=line.id)
      AND NOT EXISTS (SELECT 1 FROM rockdev.topo_line_contributions other
        WHERE other.line_id=line.id AND other.id<>original.id)
      AND NEW.line_id=original.line_id AND NEW.journal_operation_id=original.journal_operation_id
      AND NEW.actor_user_id=original.actor_user_id AND NEW.device_id=original.device_id
      AND NEW.recording_sha256=original.recording_sha256 AND NEW.background_pixel_sha256=original.background_pixel_sha256
      AND NEW.base_session_ulid=cut.cut_session_ulid AND NEW.base_reset_start_id=cut.cut_reset_start_id
      AND NEW.base_history_position=cut.cut_history_position AND NEW.state='LAYER_PENDING'
      AND rockdev.source_topo_reset_cut(original.id,cut.id)
  ) THEN RAISE EXCEPTION 'Source reset replay must retain its source recording and verified empty base'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER source_topo_reset_replay_binding BEFORE INSERT ON rockdev.topo_line_contributions
  FOR EACH ROW WHEN (NEW.source_reset_replay_of IS NOT NULL) EXECUTE FUNCTION rockdev.guard_source_topo_reset_replay();
REVOKE ALL ON FUNCTION rockdev.guard_source_topo_reset_replay() FROM PUBLIC;

-- Existing reader, completion, and journal guards still look up the same
-- immutable recording. Only the replay's effective verified base is new.
DO $migration$
DECLARE definition text; revised text;
BEGIN
  SELECT pg_get_functiondef('rockdev.guard_journal_topo_contribution_v9()'::regprocedure) INTO definition;
  revised:=replace(replace(definition,
    'revision.id=recording.base_revision_id','revision.id=coalesce(NEW.source_reset_revision_id,recording.base_revision_id)'),
    'recording.contribution_id=NEW.id','recording.contribution_id=coalesce(NEW.source_reset_replay_of,NEW.id)');
  IF revised=definition OR position('NEW.source_reset_revision_id' IN revised)=0
    OR position('NEW.source_reset_replay_of' IN revised)=0 THEN
    RAISE EXCEPTION 'Source reset replay journal guard missing';
  END IF;
  EXECUTE revised;

  SELECT pg_get_functiondef('rockdev.complete_drawpile_topo_contribution_legacy_evidence(bigint,text,text,integer,text,uuid,uuid,bigint,jsonb)'::regprocedure) INTO definition;
  revised:=replace(definition,'contribution_id=contribution.id AND line_id=contribution.line_id',
    'contribution_id=coalesce(contribution.source_reset_replay_of,contribution.id) AND line_id=contribution.line_id');
  IF revised=definition THEN RAISE EXCEPTION 'Source reset replay completion guard missing'; END IF;
  EXECUTE revised;

  SELECT pg_get_viewdef('rockdev.recording_provider_objects'::regclass) INTO definition;
  revised:=replace(definition,'recording.contribution_id = contribution.id',
    'recording.contribution_id = coalesce(contribution.source_reset_replay_of,contribution.id)');
  IF revised=definition THEN RAISE EXCEPTION 'Source reset replay recording provider binding missing'; END IF;
  EXECUTE 'CREATE OR REPLACE VIEW rockdev.recording_provider_objects WITH(security_barrier=true) AS '||revised;

  -- An incumbent worker does not know the empty-only native policy. Leave
  -- its claim entry point available for ordinary contributions only.
  SELECT pg_get_functiondef('rockdev.claim_next_drawpile_contribution_command(text,integer,integer,integer,integer)'::regprocedure) INTO definition;
  revised:=replace(definition,'FUNCTION rockdev.claim_next_drawpile_contribution_command(',
    'FUNCTION rockdev.claim_next_drawpile_contribution_command_v2(');
  IF revised=definition THEN RAISE EXCEPTION 'Source reset replay claim procedure missing'; END IF;
  EXECUTE revised;
  revised:=replace(definition,'AND contribution.state = ''LAYER_PENDING''',
    'AND contribution.state = ''LAYER_PENDING'' AND contribution.source_reset_replay_of IS NULL');
  IF revised=definition THEN RAISE EXCEPTION 'Legacy Drawpile claim filter missing'; END IF;
  EXECUTE revised;
END $migration$;
REVOKE ALL ON FUNCTION rockdev.claim_next_drawpile_contribution_command_v2(text,integer,integer,integer,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rockdev.claim_next_drawpile_contribution_command_v2(text,integer,integer,integer,integer) TO rockdev_drawpile_worker;

CREATE FUNCTION rockdev.advance_source_topo_reset_replays() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE target record; cut rockdev.drawing_revisions%ROWTYPE; recovery uuid; refresh_key text; refusal text;
BEGIN
  FOR target IN
    SELECT original.*,line.drawing_document_id,document.latest_verified_revision_id,control.terminal_at,
      job.completed_at previous_completed_at,job.failure_code previous_failure_code,job.id import_id,
      refresh.exhausted refresh_exhausted,
      (submission.archived_at IS NULL AND photo.deleted_at IS NULL AND blob.purged_at IS NULL
        AND document.state='ACTIVE' AND document.archived_at IS NULL AND document.export_freeze_state='EDITABLE'
        AND document.drawpile_session_ulid=original.base_session_ulid
        AND document.background_pixel_sha256=original.background_pixel_sha256
        AND line.state='ACTIVE' AND line.archived_at IS NULL AND line.climbing_archived_at IS NULL
        AND line.drawpile_layer_id IS NOT NULL AND line.pending_rename_id IS NULL) available,
      submission.boulder_id
    FROM rockdev.topo_line_contributions original
    JOIN rockdev.topo_lines line ON line.id=original.line_id
    JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
    JOIN rockdev.source_topo_import_lines input ON input.operation_id=line.mutation_id
      AND input.line_id=line.id AND input.contribution_id=original.id
    JOIN rockdev.source_topo_imports job ON job.id=input.import_id AND job.photo_id=document.photo_id
    JOIN rockdev.protected_photos photo ON photo.id=document.photo_id
    JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
    JOIN rockdev.media_blobs blob ON blob.id=document.background_blob_id
    JOIN rockdev.adapter_command_executions failed ON failed.idempotency_key='drawpile-contribution:'||original.id::text
    JOIN rockdev.drawpile_command_controls control ON control.idempotency_key=failed.idempotency_key
    JOIN rockdev.drawpile_command_events event ON event.idempotency_key=failed.idempotency_key
      AND event.claim_token=control.current_claim_token AND event.attempt=failed.attempts
      AND event.worker_instance_id=control.current_worker_instance_id AND event.kind='FAILED'
      AND event.terminal AND event.failure_code='agent_rejected_session_reset_conflict'
    LEFT JOIN rockdev.drawing_revisions latest ON latest.id=document.latest_verified_revision_id
    LEFT JOIN LATERAL (
      SELECT o.id,o.created_at,o.settled_at FROM rockdev.outbox o
      WHERE o.topic='drawing.revision.reconcile' AND o.aggregate_id=document.id
        AND o.payload->>'idempotencyKey'='drawing-revision:source-reset:'||original.id::text
      ORDER BY o.id LIMIT 1
    ) requested ON true
    LEFT JOIN LATERAL (
      SELECT o.id,o.created_at FROM rockdev.outbox o
      WHERE o.topic='drawing.revision.reconcile' AND o.aggregate_id=document.id
        AND o.delivered_at IS NULL AND o.settled_at IS NULL
      ORDER BY o.id LIMIT 1
    ) pending ON true
    CROSS JOIN LATERAL (VALUES (
      (requested.id IS NOT NULL AND (requested.settled_at IS NOT NULL
        OR requested.created_at<statement_timestamp()-interval '30 minutes'))
      OR (requested.id IS NULL AND pending.id IS NOT NULL
        AND greatest(pending.created_at,control.terminal_at)<statement_timestamp()-interval '30 minutes')
    )) refresh(exhausted)
    WHERE original.source_import AND original.source_reset_replay_of IS NULL
      AND original.actor_user_id='5f1c6a10-2b7e-4c3a-9d41-7a0e3c5b1f01'
      AND original.actor_user_id=line.created_by AND original.journal_operation_id=input.operation_id
      AND original.drawpile_layer_id IS NULL AND original.state='REJECTED'
      AND original.rejection_code='agent_rejected_session_reset_conflict'
      AND failed.aggregate_id=original.id AND failed.command_topic='drawpile.topo_contribution.replay'
      AND failed.state='FAILED' AND failed.last_error=original.rejection_code AND failed.result_payload IS NULL
      AND control.terminal
      AND (job.state='PENDING' OR (job.state='FAILED' AND job.failure_code=original.rejection_code))
      -- Wait without locking while a healthy renderer owns the cut, or while
      -- the owner replica cannot answer. These rows must not consume LIMIT.
      AND EXISTS (SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND
        (NOT configured OR (ready AND refreshed_at>statement_timestamp()-interval '60 seconds')))
      AND (refresh.exhausted OR (pending.id IS NULL AND requested.id IS NULL)
        OR (latest.verified_at>=control.terminal_at AND (latest.requested_at>=control.terminal_at
          OR rockdev.source_topo_reset_cut(original.id,latest.id))))
      AND NOT EXISTS (SELECT 1 FROM rockdev.audit_events audit WHERE audit.target_type='topo_line_contribution'
        AND audit.target_id=original.id::text AND audit.action='source_topo_import.reset_replay_held')
    ORDER BY control.terminal_at,original.id LIMIT 5 FOR UPDATE OF line,document,input,job SKIP LOCKED
  LOOP
    refusal:=NULL;
    refresh_key:='drawing-revision:source-reset:'||target.id::text;
    SELECT * INTO cut FROM rockdev.drawing_revisions WHERE id=target.latest_verified_revision_id;
    IF target.available IS NOT TRUE THEN
      refusal:='drawing_unavailable';
    ELSE
      BEGIN
        IF rockdev.lock_current_media_boulder(target.boulder_id) IS NOT TRUE THEN
          refusal:='drawing_unavailable';
        END IF;
      EXCEPTION WHEN object_not_in_prerequisite_state THEN
        CONTINUE; -- The current owner cache is temporarily unready.
      END;
    END IF;
    IF refusal IS NULL THEN
      IF EXISTS (SELECT 1 FROM rockdev.topo_editor_leases WHERE topo_line_id=target.line_id)
        OR EXISTS (SELECT 1 FROM rockdev.topo_line_contributions other WHERE other.line_id=target.line_id AND other.id<>target.id) THEN
        refusal:='line_has_other_work';
      ELSIF rockdev.source_topo_reset_cut(target.id,cut.id) THEN
        recovery:=public.gen_random_uuid();
        INSERT INTO rockdev.topo_line_contributions
          (id,line_id,actor_user_id,device_id,journal_operation_id,base_session_ulid,base_reset_start_id,base_history_position,
            background_pixel_sha256,recording_sha256,state,source_import,source_reset_replay_of,source_reset_revision_id)
        VALUES(recovery,target.line_id,target.actor_user_id,target.device_id,target.journal_operation_id,cut.cut_session_ulid,
          cut.cut_reset_start_id,cut.cut_history_position,target.background_pixel_sha256,target.recording_sha256,
          'LAYER_PENDING',true,target.id,cut.id);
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
            'previousFailureCode',target.previous_failure_code,'previousCompletedAt',target.previous_completed_at));
      ELSIF (cut.requested_at>=target.terminal_at AND cut.verified_at>=target.terminal_at) OR target.refresh_exhausted THEN
        refusal:='fresh_empty_cut_unverified';
      ELSE
        INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
        SELECT 'drawing.revision.reconcile',target.drawing_document_id,jsonb_build_object('drawingDocumentId',target.drawing_document_id,
          'requestedBy',target.actor_user_id,'reason','OFFLINE_MARKUP_BASE','idempotencyKey',refresh_key)
        WHERE NOT EXISTS (SELECT 1 FROM rockdev.outbox WHERE topic='drawing.revision.reconcile'
          AND aggregate_id=target.drawing_document_id
          AND (payload->>'idempotencyKey'=refresh_key OR (delivered_at IS NULL AND settled_at IS NULL)))
        ON CONFLICT DO NOTHING;
      END IF;
    END IF;
    IF refusal IS NOT NULL THEN
      INSERT INTO rockdev.audit_events(actor_service,action,target_type,target_id,detail)
      VALUES('source-topo-importer','source_topo_import.reset_replay_held','topo_line_contribution',target.id::text,
        jsonb_build_object('importId',target.import_id,'reason',refusal,'baseRevisionId',cut.id));
    END IF;
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION rockdev.advance_source_topo_reset_replays() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rockdev.advance_source_topo_reset_replays() TO rockdev_api;
