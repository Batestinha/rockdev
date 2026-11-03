-- A guidebook topo is imported as an ordinary photo with ordinary route layers:
-- afterwards people edit the lines as they would any other. The ink is written
-- through the existing recorded-contribution path by a clearly labelled system
-- actor, but onto the problem's own route layer rather than a locked branch.

ALTER TABLE rockdev.topo_line_contributions
  ADD COLUMN source_import boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN rockdev.topo_line_contributions.source_import IS
  'Ink from a source import, drawn on the line''s own editable route layer. drawpile_layer_id is that route layer, and the retained command result''s contributionLayerImmutable evidence does not apply to these rows.';

CREATE TABLE rockdev.source_topo_imports (
  id uuid PRIMARY KEY,
  boulder_id uuid NOT NULL REFERENCES rockdev.boulders(id) ON DELETE RESTRICT,
  source_id text NOT NULL CHECK (char_length(source_id) BETWEEN 1 AND 200),
  source_page integer NOT NULL CHECK (source_page>=1),
  citation text NOT NULL CHECK (char_length(citation) BETWEEN 1 AND 2000),
  image_sha256 text NOT NULL CHECK (image_sha256 ~ '^[a-f0-9]{64}$'),
  image_mime_type text NOT NULL,
  image_width integer NOT NULL CHECK (image_width>=1),
  image_height integer NOT NULL CHECK (image_height>=1),
  image_bytes bytea NOT NULL,
  upload_mutation_id uuid NOT NULL UNIQUE,
  upload_id uuid,
  photo_id uuid REFERENCES rockdev.protected_photos(id) ON DELETE RESTRICT,
  state text NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING','APPLIED','FAILED')),
  failure_code text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  completed_at timestamptz,
  UNIQUE (source_id,image_sha256,boulder_id),
  CHECK (encode(public.digest(image_bytes,'sha256'),'hex')=image_sha256)
);

CREATE TABLE rockdev.source_topo_import_lines (
  import_id uuid NOT NULL REFERENCES rockdev.source_topo_imports(id) ON DELETE RESTRICT,
  operation_id uuid NOT NULL,
  batch_id uuid NOT NULL UNIQUE,
  source_problem_id uuid NOT NULL REFERENCES rockdev.undrawn_problems(id) ON DELETE RESTRICT,
  source_label text NOT NULL CHECK (char_length(source_label) BETWEEN 1 AND 100),
  markup jsonb NOT NULL,
  line_id uuid REFERENCES rockdev.topo_lines(id) ON DELETE RESTRICT,
  contribution_id uuid REFERENCES rockdev.topo_line_contributions(id) ON DELETE RESTRICT,
  PRIMARY KEY (import_id,operation_id),
  UNIQUE (operation_id),
  UNIQUE (source_problem_id)
);
-- Everything RockDB has passed on, waiting until its problems exist here. A problem
-- held for review only delays its own line.
CREATE TABLE rockdev.source_topo_inbox (
  sequence bigint PRIMARY KEY,
  source_id uuid NOT NULL,
  source_document_id uuid NOT NULL,
  image_sha256 text NOT NULL CHECK (image_sha256 ~ '^[a-f0-9]{64}$'),
  width integer NOT NULL,
  height integer NOT NULL,
  page integer NOT NULL,
  citation text NOT NULL,
  lines jsonb NOT NULL,
  image_bytes bytea NOT NULL,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.source_topo_feed_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  after_sequence bigint NOT NULL DEFAULT 0
);
INSERT INTO rockdev.source_topo_feed_state DEFAULT VALUES;
CREATE TABLE rockdev.source_topo_inbox_lines (
  sequence bigint NOT NULL REFERENCES rockdev.source_topo_inbox(sequence) ON DELETE RESTRICT,
  source_subject_id text NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('IMPORTED','ALREADY_DRAWN')),
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (sequence,source_subject_id)
);
CREATE INDEX source_topo_import_pending ON rockdev.source_topo_imports (created_at) WHERE state='PENDING';
CREATE INDEX source_topo_import_line ON rockdev.source_topo_import_lines (line_id);

-- Source ink lives on route layers, so it is not a locked branch for exports.
CREATE OR REPLACE FUNCTION rockdev.snapshot_drawpile_export_contributions()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  pending_count integer;
  applied_count integer;
BEGIN
  SELECT count(*)::integer INTO pending_count
  FROM rockdev.topo_line_contributions AS contribution
  JOIN rockdev.topo_lines AS line ON line.id = contribution.line_id
  WHERE line.drawing_document_id = NEW.drawing_document_id
    AND contribution.state IN ('RECEIVED', 'LAYER_PENDING');
  IF pending_count <> 0 THEN
    RAISE EXCEPTION 'pending Drawpile contributions must settle before export'
      USING ERRCODE = '23514';
  END IF;

  SELECT count(*)::integer INTO applied_count
  FROM rockdev.topo_line_contributions AS contribution
  JOIN rockdev.topo_lines AS line ON line.id = contribution.line_id
  WHERE line.drawing_document_id = NEW.drawing_document_id
    AND contribution.state = 'APPLIED' AND NOT contribution.source_import;
  IF applied_count > 4096 OR EXISTS (
    SELECT 1
    FROM rockdev.topo_line_contributions AS contribution
    JOIN rockdev.topo_lines AS line ON line.id = contribution.line_id
    WHERE line.drawing_document_id = NEW.drawing_document_id
      AND contribution.state = 'APPLIED' AND NOT contribution.source_import
      AND (line.state <> 'ACTIVE' OR contribution.drawpile_layer_id IS NULL)
  ) THEN
    RAISE EXCEPTION 'applied Drawpile contribution set is not exportable'
      USING ERRCODE = '23514';
  END IF;

  INSERT INTO rockdev.drawing_export_job_contributions (
    export_job_id, contribution_id, line_id, actor_user_id,
    recording_sha256, layer_name, drawpile_layer_id, replay_policy
  )
  SELECT NEW.id, contribution.id, contribution.line_id,
         contribution.actor_user_id, contribution.recording_sha256,
         rockdev.drawpile_contribution_layer_name(
           line.stable_code, contribution.actor_user_id, contribution.id
         ),
         contribution.drawpile_layer_id,
         'ATTRIBUTED_IMMUTABLE_BRUSH_BRANCH_V1'
  FROM rockdev.topo_line_contributions AS contribution
  JOIN rockdev.topo_lines AS line ON line.id = contribution.line_id
  WHERE line.drawing_document_id = NEW.drawing_document_id
    AND contribution.state = 'APPLIED' AND NOT contribution.source_import
  ORDER BY contribution.drawpile_layer_id;
  RETURN NEW;
END;
$function$;

-- A source import completes on its own line's route layer, and only there.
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
    IF contribution.source_import
       AND line.drawpile_layer_id IS DISTINCT FROM target_drawpile_layer_id THEN
      domain_available := false;
    END IF;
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
           AND NOT (contribution.source_import AND other_line.id = line.id)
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

REVOKE ALL ON rockdev.source_topo_imports,rockdev.source_topo_import_lines,rockdev.source_topo_inbox,rockdev.source_topo_feed_state,rockdev.source_topo_inbox_lines FROM PUBLIC;
DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT,UPDATE ON rockdev.source_topo_imports,rockdev.source_topo_import_lines,rockdev.source_topo_inbox,rockdev.source_topo_feed_state,rockdev.source_topo_inbox_lines TO rockdev_api;
    GRANT INSERT ON rockdev.offline_sync_batches_v9 TO rockdev_api;
  END IF;
END;
$grant$;
