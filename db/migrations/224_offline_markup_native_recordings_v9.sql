-- New field journals retain their own native recordings. Retired offline
-- batch/object identities and receipts remain unchanged.
CREATE TABLE rockdev.offline_markup_operations_v9 (
  actor_user_id uuid NOT NULL,operation_id uuid NOT NULL,
  batch_id uuid NOT NULL REFERENCES rockdev.offline_sync_batches_v9(batch_id) ON DELETE RESTRICT,
  request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[a-f0-9]{64}$'),
  accepted_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(actor_user_id,operation_id)
);
CREATE FUNCTION rockdev.guard_offline_markup_operation_v9() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $guard$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM rockdev.offline_sync_batches_v9 batch,
    LATERAL jsonb_array_elements(batch.payload->'operations') item
    WHERE batch.batch_id=NEW.batch_id AND batch.actor_user_id=NEW.actor_user_id
      AND item->>'operationId'=NEW.operation_id::text AND item->>'kind'='TOPO_MARKUP') THEN
    RAISE EXCEPTION 'Markup operation must bind its original account journal';
  END IF;
  RETURN NEW;
END $guard$;
CREATE TRIGGER offline_markup_operation_v9_binding BEFORE INSERT ON rockdev.offline_markup_operations_v9
  FOR EACH ROW EXECUTE FUNCTION rockdev.guard_offline_markup_operation_v9();
CREATE TRIGGER offline_markup_operation_v9_immutable BEFORE UPDATE OR DELETE ON rockdev.offline_markup_operations_v9
  FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER offline_markup_operation_v9_no_truncate BEFORE TRUNCATE ON rockdev.offline_markup_operations_v9
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();
REVOKE ALL ON rockdev.offline_markup_operations_v9 FROM PUBLIC;
REVOKE ALL ON FUNCTION rockdev.guard_offline_markup_operation_v9() FROM PUBLIC;
CREATE TABLE rockdev.offline_markup_recordings_v9 (
  actor_user_id uuid NOT NULL,operation_id uuid NOT NULL,
  batch_id uuid NOT NULL REFERENCES rockdev.offline_sync_batches_v9(batch_id) ON DELETE RESTRICT,
  request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[a-f0-9]{64}$'),
  photo_id uuid NOT NULL REFERENCES rockdev.protected_photos(id) ON DELETE RESTRICT,
  line_id uuid NOT NULL REFERENCES rockdev.topo_lines(id) ON DELETE RESTRICT,
  contribution_id uuid NOT NULL UNIQUE REFERENCES rockdev.topo_line_contributions(id)
    DEFERRABLE INITIALLY DEFERRED,
  base_revision_id uuid NOT NULL REFERENCES rockdev.drawing_revisions(id) ON DELETE RESTRICT,
  sha256 text NOT NULL CHECK(sha256 ~ '^[a-f0-9]{64}$'),
  byte_size bigint NOT NULL CHECK(byte_size BETWEEN 1 AND 33554432),
  mime_type text NOT NULL CHECK(mime_type='application/x-drawpile-recording'),bytes bytea NOT NULL,
  retained_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(actor_user_id,operation_id),
  FOREIGN KEY(actor_user_id,operation_id) REFERENCES rockdev.offline_markup_operations_v9(actor_user_id,operation_id) ON DELETE RESTRICT,
  CHECK(octet_length(bytes)=byte_size),CHECK(encode(public.digest(bytes,'sha256'),'hex')=sha256)
);
ALTER TABLE rockdev.topo_line_contributions ADD COLUMN journal_operation_id uuid,
  ADD CONSTRAINT topo_contribution_journal_fk FOREIGN KEY(actor_user_id,journal_operation_id)
    REFERENCES rockdev.offline_markup_recordings_v9(actor_user_id,operation_id) ON DELETE RESTRICT,
  ADD CONSTRAINT topo_contribution_journal_source CHECK(journal_operation_id IS NULL OR
    offline_batch_id IS NULL AND recording_object_id IS NULL);
CREATE FUNCTION rockdev.guard_offline_markup_recording_v9() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $guard$
DECLARE operation jsonb; original_photo uuid;
BEGIN
  SELECT item INTO operation FROM rockdev.offline_sync_batches_v9 batch,
    LATERAL jsonb_array_elements(batch.payload->'operations') item
    WHERE batch.batch_id=NEW.batch_id AND batch.actor_user_id=NEW.actor_user_id
      AND item->>'operationId'=NEW.operation_id::text AND item->>'kind'='TOPO_MARKUP';
  IF operation->'photo'->>'referenceKind'='PHOTO' THEN
    original_photo=(operation->'photo'->>'photoId')::uuid;
  ELSIF operation->'photo'->>'referenceKind'='JOURNAL_PHOTO' THEN
    SELECT (receipt.receipt->>'recordId')::uuid INTO original_photo
    FROM rockdev.offline_sync_operation_receipts_v9 receipt
    JOIN rockdev.offline_sync_batches_v9 batch ON batch.batch_id=receipt.batch_id
    WHERE batch.actor_user_id=NEW.actor_user_id AND batch.batch_id=(operation->'photo'->>'batchId')::uuid
      AND receipt.operation_id=(operation->'photo'->>'operationId')::uuid AND receipt.status='APPLIED'
      AND receipt.receipt->>'localPhotoId'=operation->'photo'->>'localPhotoId';
  END IF;
  IF original_photo IS NULL OR original_photo<>NEW.photo_id OR NOT EXISTS(
    SELECT 1 FROM rockdev.offline_markup_operations_v9 binding WHERE binding.actor_user_id=NEW.actor_user_id
      AND binding.operation_id=NEW.operation_id AND binding.batch_id=NEW.batch_id AND binding.request_sha256=NEW.request_sha256
  ) OR NOT EXISTS(
    SELECT 1 FROM rockdev.protected_photos photo
    JOIN rockdev.media_blobs blob ON blob.id=photo.blob_id
    JOIN rockdev.topo_lines line ON line.drawing_document_id=
      (SELECT id FROM rockdev.drawing_documents WHERE photo_id=photo.id)
    JOIN rockdev.drawing_revisions revision ON revision.id=NEW.base_revision_id
    JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
    WHERE photo.id=NEW.photo_id AND line.id=NEW.line_id AND line.created_by=NEW.actor_user_id
      AND photo.deleted_at IS NULL AND blob.purged_at IS NULL
      AND line.archived_at IS NULL AND document.archived_at IS NULL
      AND document.state='ACTIVE' AND document.export_freeze_state='EDITABLE'
      AND line.mutation_id=NEW.operation_id AND blob.sha256=operation->'markup'->'image'->>'sha256'
      AND blob.width=(operation->'markup'->'image'->>'width')::integer
      AND blob.height=(operation->'markup'->'image'->>'height')::integer
      AND revision.drawing_document_id=document.id AND revision.verified
      AND revision.cut_session_ulid=document.drawpile_session_ulid) THEN
    RAISE EXCEPTION 'Offline markup must bind its original actor, photo, problem and verified base';
  END IF;
  RETURN NEW;
END $guard$;
CREATE TRIGGER offline_markup_recording_v9_binding BEFORE INSERT ON rockdev.offline_markup_recordings_v9
  FOR EACH ROW EXECUTE FUNCTION rockdev.guard_offline_markup_recording_v9();
CREATE TRIGGER offline_markup_recording_v9_immutable BEFORE UPDATE OR DELETE ON rockdev.offline_markup_recordings_v9
  FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER offline_markup_recording_v9_no_truncate BEFORE TRUNCATE ON rockdev.offline_markup_recordings_v9
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE FUNCTION rockdev.guard_journal_topo_contribution_v9() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $guard$
BEGIN
  IF TG_OP='UPDATE' AND OLD.journal_operation_id IS DISTINCT FROM NEW.journal_operation_id THEN
    RAISE EXCEPTION 'A contribution journal identity is immutable';
  END IF;
  IF NEW.journal_operation_id IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM rockdev.offline_markup_recordings_v9 recording
    JOIN rockdev.offline_sync_batches_v9 batch ON batch.batch_id=recording.batch_id
    JOIN rockdev.drawing_revisions revision ON revision.id=recording.base_revision_id
    JOIN rockdev.drawing_documents document ON document.id=revision.drawing_document_id
    WHERE recording.actor_user_id=NEW.actor_user_id AND recording.operation_id=NEW.journal_operation_id
      AND recording.contribution_id=NEW.id AND recording.line_id=NEW.line_id
      AND recording.sha256=NEW.recording_sha256 AND batch.device_id=NEW.device_id
      AND revision.cut_session_ulid=NEW.base_session_ulid AND revision.cut_reset_start_id=NEW.base_reset_start_id
      AND revision.cut_history_position=NEW.base_history_position
      AND document.background_pixel_sha256=NEW.background_pixel_sha256) THEN
    RAISE EXCEPTION 'A contribution must bind its retained journal recording and verified cut';
  END IF;
  RETURN NEW;
END $guard$;
CREATE TRIGGER journal_topo_contribution_v9_binding BEFORE INSERT OR UPDATE ON rockdev.topo_line_contributions
  FOR EACH ROW EXECUTE FUNCTION rockdev.guard_journal_topo_contribution_v9();
REVOKE ALL ON rockdev.offline_markup_recordings_v9 FROM PUBLIC;
REVOKE ALL ON FUNCTION rockdev.guard_offline_markup_recording_v9(),rockdev.guard_journal_topo_contribution_v9() FROM PUBLIC;
DO $grants$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT ON rockdev.offline_markup_operations_v9,rockdev.offline_markup_recordings_v9 TO rockdev_api;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_drawpile_worker') THEN
    GRANT SELECT ON rockdev.offline_markup_recordings_v9 TO rockdev_drawpile_worker;
  END IF;
END $grants$;

CREATE OR REPLACE FUNCTION rockdev.complete_drawpile_topo_contribution_legacy_evidence(
  target_outbox_id bigint,
  target_idempotency_key text,
  target_payload_sha256 text,
  target_attempt integer,
  target_worker_instance_id text,
  target_claim_token uuid,
  target_contribution_id uuid,
  target_drawpile_layer_id bigint,
  target_result_payload jsonb
)
RETURNS TABLE (
  completion_outcome rockdev.drawpile_command_completion_outcome,
  failure_code rockdev.drawpile_command_failure_code
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  execution rockdev.adapter_command_executions%ROWTYPE;
  outbox_row rockdev.outbox%ROWTYPE;
  control rockdev.drawpile_command_controls%ROWTYPE;
  contribution rockdev.topo_line_contributions%ROWTYPE;
  line rockdev.topo_lines%ROWTYPE;
  document rockdev.drawing_documents%ROWTYPE;
  object_row rockdev.offline_sync_objects%ROWTYPE;
  expected_result jsonb;
  result_sha256 text;
  orphan_code rockdev.drawpile_command_failure_code;
  domain_available boolean;
  replayed_count integer;
BEGIN
  IF target_worker_instance_id !~ '^[a-z0-9][a-z0-9._-]{0,127}$'
     OR target_payload_sha256 !~ '^[a-f0-9]{64}$'
     OR target_attempt NOT BETWEEN 1 AND 20
     OR target_drawpile_layer_id NOT BETWEEN 1 AND 8388607
     OR jsonb_typeof(target_result_payload) IS DISTINCT FROM 'object'
     OR octet_length(convert_to(target_result_payload::text, 'UTF8')) > 65536
     OR jsonb_typeof(target_result_payload -> 'replayedMessageCount')
       IS DISTINCT FROM 'number' THEN
    RAISE EXCEPTION 'invalid Drawpile contribution completion input';
  END IF;
  replayed_count := (target_result_payload ->> 'replayedMessageCount')::integer;
  IF replayed_count NOT BETWEEN 1 AND 5000000 THEN
    RAISE EXCEPTION 'invalid Drawpile contribution replay count';
  END IF;
  SELECT * INTO STRICT outbox_row FROM rockdev.outbox
  WHERE id = target_outbox_id FOR UPDATE;
  SELECT * INTO STRICT execution FROM rockdev.adapter_command_executions
  WHERE idempotency_key = target_idempotency_key FOR UPDATE;
  SELECT * INTO STRICT control FROM rockdev.drawpile_command_controls
  WHERE idempotency_key = target_idempotency_key FOR UPDATE;
  SELECT * INTO STRICT contribution FROM rockdev.topo_line_contributions
  WHERE id = target_contribution_id FOR UPDATE;
  SELECT * INTO STRICT line FROM rockdev.topo_lines
  WHERE id = contribution.line_id FOR UPDATE;
  SELECT * INTO STRICT document FROM rockdev.drawing_documents
  WHERE id = line.drawing_document_id FOR UPDATE;
  IF contribution.journal_operation_id IS NULL THEN
    SELECT * INTO STRICT object_row FROM rockdev.offline_sync_objects
    WHERE batch_id=contribution.offline_batch_id AND object_id=contribution.recording_object_id FOR UPDATE;
  ELSE
    SELECT 'DRAWPILE_RECORDING'::rockdev.offline_object_kind,sha256,byte_size,mime_type,bytes
    INTO STRICT object_row.kind,object_row.sha256,object_row.byte_size,object_row.mime_type,object_row.bytes
    FROM rockdev.offline_markup_recordings_v9
    WHERE actor_user_id=contribution.actor_user_id AND operation_id=contribution.journal_operation_id
      AND contribution_id=contribution.id AND line_id=contribution.line_id FOR SHARE;
  END IF;

  IF outbox_row.topic IS DISTINCT FROM 'drawpile.topo_contribution.replay'
     OR outbox_row.aggregate_id IS DISTINCT FROM contribution.id
     OR execution.outbox_id IS DISTINCT FROM outbox_row.id
     OR execution.adapter_key IS DISTINCT FROM 'drawpile'
     OR execution.command_topic IS DISTINCT FROM outbox_row.topic
     OR execution.aggregate_id IS DISTINCT FROM contribution.id
     OR execution.payload_sha256 IS DISTINCT FROM target_payload_sha256
     OR encode(public.digest(convert_to(outbox_row.payload::text, 'UTF8'), 'sha256'), 'hex')
       IS DISTINCT FROM target_payload_sha256
     OR outbox_row.payload ->> 'contributionId' IS DISTINCT FROM contribution.id::text
     OR outbox_row.payload ->> 'lineId' IS DISTINCT FROM line.id::text
     OR outbox_row.payload ->> 'drawingDocumentId' IS DISTINCT FROM document.id::text
     OR outbox_row.payload ->> 'idempotencyKey' IS DISTINCT FROM target_idempotency_key
     OR target_idempotency_key IS DISTINCT FROM
       'drawpile-contribution:' || contribution.id::text THEN
    RAISE EXCEPTION 'Drawpile contribution completion identity mismatch';
  END IF;

  expected_result := jsonb_build_object(
    'schemaVersion', 1,
    'status', 'succeeded',
    'commandTopic', 'drawpile.topo_contribution.replay',
    'idempotencyKey', target_idempotency_key,
    'payloadSha256', target_payload_sha256,
    'contributionId', contribution.id,
    'drawingDocumentId', document.id,
    'drawpileSessionUlid', document.drawpile_session_ulid,
    'lineId', line.id,
    'actorUserId', contribution.actor_user_id,
    'recordingSha256', contribution.recording_sha256,
    'layerName', rockdev.drawpile_contribution_layer_name(
      line.stable_code, contribution.actor_user_id, contribution.id
    ),
    'drawpileLayerId', target_drawpile_layer_id,
    'replayedMessageCount', replayed_count,
    'verification', jsonb_build_object(
      'serverRelease', '2.3.0',
      'protocolVersion', '25.1',
      'recordingDigestVerified', true,
      'baseSessionAndResetMatched', true,
      'laterLiveHistoryAccepted', true,
      'brushMessagesOnly', true,
      'contributionLayerImmutable', true,
      'durableSynchronized', true
    )
  );
  IF target_result_payload IS DISTINCT FROM expected_result THEN
    RAISE EXCEPTION 'Drawpile contribution completion result contract mismatch';
  END IF;
  result_sha256 := encode(
    public.digest(convert_to(target_result_payload::text, 'UTF8'), 'sha256'), 'hex'
  );
  IF NOT EXISTS (
    SELECT 1 FROM rockdev.drawpile_command_events AS event
    WHERE event.idempotency_key = target_idempotency_key
      AND event.claim_token = target_claim_token
      AND event.attempt = target_attempt
      AND event.worker_instance_id = target_worker_instance_id
      AND event.kind = 'CLAIMED'
  ) THEN
    RAISE EXCEPTION 'Drawpile contribution completion claim identity mismatch';
  END IF;
  IF execution.state = 'SUCCEEDED' THEN
    IF execution.result_payload IS DISTINCT FROM target_result_payload
       OR contribution.state IS DISTINCT FROM 'APPLIED'
       OR contribution.drawpile_layer_id IS DISTINCT FROM target_drawpile_layer_id THEN
      RAISE EXCEPTION 'Drawpile contribution completion result conflict';
    END IF;
    completion_outcome := 'STALE';
    failure_code := NULL;
    RETURN NEXT;
    RETURN;
  END IF;
  IF execution.result_payload IS NOT NULL THEN
    IF execution.result_payload IS DISTINCT FROM target_result_payload THEN
      RAISE EXCEPTION 'Drawpile contribution terminal result conflict';
    END IF;
    SELECT event.failure_code INTO STRICT orphan_code
    FROM rockdev.drawpile_command_events AS event
    WHERE event.idempotency_key = target_idempotency_key
      AND event.kind = 'ORPHANED'
      AND event.result_payload_sha256 = result_sha256;
    completion_outcome := 'ORPHANED';
    failure_code := orphan_code;
    RETURN NEXT;
    RETURN;
  END IF;
  IF execution.state = 'FAILED' AND control.terminal THEN
    orphan_code := execution.last_error::rockdev.drawpile_command_failure_code;
  ELSIF execution.state NOT IN ('RUNNING', 'FAILED') OR control.terminal THEN
    completion_outcome := 'STALE';
    failure_code := NULL;
    RETURN NEXT;
    RETURN;
  ELSE
    PERFORM 1
    FROM rockdev.protected_photos AS photo
    JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
    JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
    JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
    WHERE photo.id = document.photo_id
      AND photo.deleted_at IS NULL AND blob.purged_at IS NULL
      AND photo.freeze_state = 'FROZEN'
      AND blob.id = document.background_blob_id
      AND submission.archived_at IS NULL
      AND rockdev.lock_current_media_boulder(boulder.id)
    FOR UPDATE OF photo, blob, submission, boulder;
    domain_available := FOUND;
    IF NOT domain_available
       OR contribution.state IS DISTINCT FROM 'LAYER_PENDING'
       OR contribution.drawpile_layer_id IS NOT NULL
       OR line.state IS DISTINCT FROM 'ACTIVE'
       OR document.state IS DISTINCT FROM 'ACTIVE'
       OR document.export_freeze_state IS DISTINCT FROM 'EDITABLE' THEN
      orphan_code := 'drawing_unavailable';
    ELSIF document.drawpile_session_ulid IS DISTINCT FROM contribution.base_session_ulid
       OR contribution.background_pixel_sha256 IS DISTINCT FROM document.background_pixel_sha256
       OR object_row.kind IS DISTINCT FROM 'DRAWPILE_RECORDING'
       OR object_row.mime_type IS DISTINCT FROM 'application/x-drawpile-recording'
       OR object_row.sha256 IS DISTINCT FROM contribution.recording_sha256
       OR object_row.bytes IS NULL
       OR octet_length(object_row.bytes) IS DISTINCT FROM object_row.byte_size
       OR EXISTS (
         SELECT 1 FROM rockdev.topo_lines AS other_line
         WHERE other_line.drawing_document_id = document.id
           AND other_line.drawpile_layer_id = target_drawpile_layer_id
       )
       OR EXISTS (
         SELECT 1
         FROM rockdev.topo_line_contributions AS other_contribution
         JOIN rockdev.topo_lines AS other_line
           ON other_line.id = other_contribution.line_id
         WHERE other_line.drawing_document_id = document.id
           AND other_contribution.id <> contribution.id
           AND other_contribution.drawpile_layer_id = target_drawpile_layer_id
       ) THEN
      orphan_code := 'command_identity_mismatch';
    ELSE
      orphan_code := NULL;
    END IF;
  END IF;

  IF orphan_code IS NOT NULL THEN
    UPDATE rockdev.adapter_command_executions
    SET state = 'FAILED', last_attempted_at = clock_timestamp(),
        last_error = orphan_code::text, result_payload = target_result_payload,
        completed_at = NULL
    WHERE idempotency_key = target_idempotency_key;
    UPDATE rockdev.drawpile_command_controls
    SET terminal = true, terminal_at = clock_timestamp()
    WHERE idempotency_key = target_idempotency_key;
    UPDATE rockdev.outbox
    SET attempts = greatest(attempts, target_attempt),
        last_error = orphan_code::text
    WHERE id = target_outbox_id;
    UPDATE rockdev.topo_line_contributions
    SET state = 'REJECTED', rejection_code = orphan_code::text,
        drawpile_layer_id = target_drawpile_layer_id
    WHERE id = contribution.id AND state = 'LAYER_PENDING';
    INSERT INTO rockdev.drawpile_command_events (
      idempotency_key, claim_token, attempt, worker_instance_id, kind,
      failure_code, terminal, result_payload_sha256
    ) VALUES (
      target_idempotency_key, target_claim_token, target_attempt,
      target_worker_instance_id, 'ORPHANED', orphan_code, true, result_sha256
    );
    INSERT INTO rockdev.audit_events (
      actor_service, action, target_type, target_id, detail
    ) VALUES (
      'topomare-drawpile-worker',
      'rockdev.drawpile.contribution.orphaned_result',
      'rockdev.topo_line_contribution', contribution.id::text,
      jsonb_build_object(
        'schemaVersion', 1, 'idempotencyKey', target_idempotency_key,
        'attempt', target_attempt, 'failureCode', orphan_code::text,
        'drawpileLayerId', target_drawpile_layer_id,
        'payloadSha256', target_payload_sha256,
        'resultPayloadSha256', result_sha256, 'cleanupRequired', true
      )
    );
    completion_outcome := 'ORPHANED';
    failure_code := orphan_code;
    RETURN NEXT;
    RETURN;
  END IF;

  UPDATE rockdev.topo_line_contributions
  SET state = 'APPLIED', drawpile_layer_id = target_drawpile_layer_id,
      applied_at = clock_timestamp(), rejection_code = NULL
  WHERE id = contribution.id;
  UPDATE rockdev.adapter_command_executions
  SET state = 'SUCCEEDED', completed_at = clock_timestamp(),
      last_error = NULL, result_payload = target_result_payload
  WHERE idempotency_key = target_idempotency_key;
  UPDATE rockdev.drawpile_command_controls
  SET terminal = true, terminal_at = clock_timestamp()
  WHERE idempotency_key = target_idempotency_key;
  UPDATE rockdev.outbox
  SET delivered_at = clock_timestamp(), attempts = greatest(attempts, target_attempt),
      last_error = NULL
  WHERE id = target_outbox_id;
  INSERT INTO rockdev.drawpile_command_events (
    idempotency_key, claim_token, attempt, worker_instance_id,
    kind, terminal, result_payload_sha256
  ) VALUES (
    target_idempotency_key, target_claim_token, target_attempt,
    target_worker_instance_id, 'SUCCEEDED', true, result_sha256
  );
  INSERT INTO rockdev.audit_events (
    actor_user_id, actor_service, action, target_type, target_id, detail
  ) VALUES (
    contribution.actor_user_id, 'topomare-drawpile-worker',
    'rockdev.drawpile.contribution.applied',
    'rockdev.topo_line_contribution', contribution.id::text,
    jsonb_build_object(
      'schemaVersion', 1, 'lineId', line.id,
      'idempotencyKey', target_idempotency_key,
      'drawpileLayerId', target_drawpile_layer_id,
      'recordingSha256', contribution.recording_sha256,
      'replayedMessageCount', replayed_count,
      'payloadSha256', target_payload_sha256,
      'resultPayloadSha256', result_sha256
    )
  );
  completion_outcome := 'APPLIED';
  failure_code := NULL;
  RETURN NEXT;
END;
$function$;

CREATE OR REPLACE FUNCTION rockdev.complete_drawpile_topo_contribution(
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
  JOIN rockdev.topo_line_contributions contribution ON contribution.id=queued.aggregate_id
  JOIN rockdev.topo_lines line ON line.id=contribution.line_id
  JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
  WHERE queued.id=target_outbox_id AND contribution.id=target_contribution_id
    AND queued.topic='drawpile.topo_contribution.replay'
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
  INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
  SELECT 'drawing.revision.reconcile',document.id,jsonb_build_object('drawingDocumentId',document.id,
    'requestedBy',contribution.actor_user_id,'reason','OFFLINE_MARKUP_APPLIED',
    'idempotencyKey','drawing-revision:contribution:'||contribution.id::text)
  FROM rockdev.topo_line_contributions contribution JOIN rockdev.topo_lines line ON line.id=contribution.line_id
  JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
  WHERE contribution.id=target_contribution_id AND contribution.state='APPLIED'
    AND NOT EXISTS(SELECT 1 FROM rockdev.outbox queued WHERE queued.topic='drawing.revision.reconcile'
      AND queued.payload->>'idempotencyKey'='drawing-revision:contribution:'||contribution.id::text);
END;
$$;


-- The private provider keeps its one-view database privilege boundary.
CREATE OR REPLACE VIEW rockdev.recording_provider_objects WITH(security_barrier=true) AS
SELECT contribution.id contribution_id,object.sha256,object.byte_size,object.mime_type,object.bytes,contribution.drawpile_layer_id
FROM rockdev.topo_line_contributions contribution JOIN rockdev.offline_sync_objects object
 ON object.batch_id=contribution.offline_batch_id AND object.object_id=contribution.recording_object_id
WHERE contribution.state='LAYER_PENDING' AND contribution.drawpile_layer_id IS NULL
 AND object.kind='DRAWPILE_RECORDING' AND object.mime_type='application/x-drawpile-recording'
 AND object.bytes IS NOT NULL AND object.byte_size BETWEEN 1 AND 33554432
UNION ALL
SELECT contribution.id,recording.sha256,recording.byte_size,recording.mime_type,recording.bytes,contribution.drawpile_layer_id
FROM rockdev.topo_line_contributions contribution JOIN rockdev.offline_markup_recordings_v9 recording
 ON recording.actor_user_id=contribution.actor_user_id AND recording.operation_id=contribution.journal_operation_id
 AND recording.contribution_id=contribution.id AND recording.sha256=contribution.recording_sha256
WHERE contribution.state='LAYER_PENDING' AND contribution.drawpile_layer_id IS NULL;
