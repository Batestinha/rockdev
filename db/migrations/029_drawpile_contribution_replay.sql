-- Durable, least-privilege replay of Mergin-retained offline Drawpile brush
-- recordings into immutable, attributed branch layers.

CREATE FUNCTION rockdev.drawpile_contribution_layer_name(
  target_stable_code text,
  target_actor_user_id uuid,
  target_contribution_id uuid
)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
SET search_path = pg_catalog
AS $function$
  SELECT target_stable_code || ' contribution ' || target_actor_user_id::text
    || ' ' || left(target_contribution_id::text, 8)
  WHERE target_stable_code ~ '^R[0-9]{3,}$'
    AND char_length(target_stable_code) BETWEEN 4 AND 24
$function$;

CREATE UNIQUE INDEX rockdev_drawpile_contribution_outbox_idempotency_unique
ON rockdev.outbox ((payload ->> 'idempotencyKey'))
WHERE topic = 'drawpile.topo_contribution.replay';

CREATE OR REPLACE FUNCTION rockdev.guard_drawpile_outbox_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
BEGIN
  IF NEW.topic LIKE 'drawpile.%'
     AND NEW.topic NOT IN (
       'drawpile.document.provision',
       'drawpile.route_layer.create',
       'drawpile.topo_contribution.replay',
       'drawpile.export.freeze',
       'drawpile.session.reset'
     ) THEN
    RAISE EXCEPTION 'unsupported Drawpile outbox topic';
  ELSIF NEW.topic = 'drawpile.document.provision' THEN
    IF jsonb_typeof(NEW.payload) IS DISTINCT FROM 'object'
       OR NOT (NEW.payload ?& ARRAY[
         'drawingDocumentId', 'photoId', 'backgroundBlobId',
         'backgroundBlobSha256', 'backgroundPixelSha256',
         'idempotencyKey', 'bootstrapContract', 'bootstrapContractSha256'
       ])
       OR NEW.payload - ARRAY[
         'drawingDocumentId', 'photoId', 'backgroundBlobId',
         'backgroundBlobSha256', 'backgroundPixelSha256',
         'idempotencyKey', 'bootstrapContract', 'bootstrapContractSha256'
       ] IS DISTINCT FROM '{}'::jsonb
       OR NOT EXISTS (
         SELECT 1
         FROM rockdev.drawing_documents AS document
         JOIN rockdev.media_blobs AS blob
           ON blob.id = document.background_blob_id
         WHERE document.id = NEW.aggregate_id
           AND NEW.payload ->> 'drawingDocumentId' = document.id::text
           AND NEW.payload ->> 'photoId' = document.photo_id::text
           AND NEW.payload ->> 'backgroundBlobId' = document.background_blob_id::text
           AND NEW.payload ->> 'backgroundBlobSha256' = blob.sha256
           AND NEW.payload ->> 'backgroundPixelSha256' = document.background_pixel_sha256
           AND NEW.payload ->> 'idempotencyKey' = document.provisioning_idempotency_key
           AND NEW.payload -> 'bootstrapContract' = document.bootstrap_contract
           AND NEW.payload ->> 'bootstrapContractSha256' = document.bootstrap_contract_sha256
       ) THEN
      RAISE EXCEPTION 'Drawpile provision outbox payload does not match its document';
    END IF;
  ELSIF NEW.topic = 'drawpile.route_layer.create' THEN
    IF jsonb_typeof(NEW.payload) IS DISTINCT FROM 'object'
       OR NOT (NEW.payload ?& ARRAY[
         'drawingDocumentId', 'lineId', 'stableCode', 'semanticLayerId',
         'label', 'layerName', 'brushPolicy', 'idempotencyKey'
       ])
       OR NEW.payload - ARRAY[
         'drawingDocumentId', 'lineId', 'stableCode', 'semanticLayerId',
         'label', 'layerName', 'brushPolicy', 'idempotencyKey'
       ] IS DISTINCT FROM '{}'::jsonb
       OR NOT EXISTS (
         SELECT 1
         FROM rockdev.topo_lines AS line
         JOIN rockdev.drawing_documents AS document
           ON document.id = line.drawing_document_id
         WHERE document.id = NEW.aggregate_id
           AND NEW.payload ->> 'drawingDocumentId' = document.id::text
           AND NEW.payload ->> 'lineId' = line.id::text
           AND NEW.payload ->> 'semanticLayerId' = line.semantic_layer_id::text
           AND NEW.payload ->> 'stableCode' = line.stable_code
           AND NEW.payload ->> 'label' = line.label
           AND NEW.payload ->> 'brushPolicy' = line.brush_policy
           AND NEW.payload ->> 'idempotencyKey' = 'drawpile-layer:' || line.id::text
           AND jsonb_typeof(NEW.payload -> 'layerName') = 'string'
           AND char_length(NEW.payload ->> 'layerName') BETWEEN 1 AND 160
           AND NEW.payload ->> 'layerName' = rockdev.drawpile_route_layer_name(
             line.stable_code, line.label
           )
       ) THEN
      RAISE EXCEPTION 'Drawpile route-layer outbox payload does not match its line';
    END IF;
  ELSIF NEW.topic = 'drawpile.topo_contribution.replay' THEN
    IF jsonb_typeof(NEW.payload) IS DISTINCT FROM 'object'
       OR NOT (NEW.payload ?& ARRAY[
         'drawingDocumentId', 'lineId', 'contributionId', 'idempotencyKey'
       ])
       OR NEW.payload - ARRAY[
         'drawingDocumentId', 'lineId', 'contributionId', 'idempotencyKey'
       ] IS DISTINCT FROM '{}'::jsonb
       OR NOT EXISTS (
         SELECT 1
         FROM rockdev.topo_line_contributions AS contribution
         JOIN rockdev.topo_lines AS line ON line.id = contribution.line_id
         JOIN rockdev.drawing_documents AS document
           ON document.id = line.drawing_document_id
         WHERE contribution.id = NEW.aggregate_id
           AND NEW.payload ->> 'contributionId' = contribution.id::text
           AND NEW.payload ->> 'lineId' = line.id::text
           AND NEW.payload ->> 'drawingDocumentId' = document.id::text
           AND NEW.payload ->> 'idempotencyKey' =
             'drawpile-contribution:' || contribution.id::text
           AND contribution.state = 'LAYER_PENDING'
           AND contribution.drawpile_layer_id IS NULL
       ) THEN
      RAISE EXCEPTION 'Drawpile contribution outbox payload does not match its retained recording';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE FUNCTION rockdev.claim_next_drawpile_contribution_command(
  target_worker_instance_id text,
  target_recovery_after_seconds integer,
  target_max_attempts integer,
  target_retry_base_seconds integer,
  target_retry_max_seconds integer
)
RETURNS TABLE (
  outbox_id bigint,
  command_topic text,
  aggregate_id uuid,
  idempotency_key text,
  payload jsonb,
  payload_sha256 text,
  attempt integer,
  claim_token uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  candidate rockdev.outbox%ROWTYPE;
  existing rockdev.adapter_command_executions%ROWTYPE;
  control rockdev.drawpile_command_controls%ROWTYPE;
  expected_key text;
  expected_sha256 text;
  now_at timestamptz := clock_timestamp();
BEGIN
  IF target_worker_instance_id !~ '^[a-z0-9][a-z0-9._-]{0,127}$'
     OR target_recovery_after_seconds NOT BETWEEN 30 AND 86400
     OR target_max_attempts NOT BETWEEN 1 AND 20
     OR target_retry_base_seconds NOT BETWEEN 1 AND 86400
     OR target_retry_max_seconds NOT BETWEEN target_retry_base_seconds AND 604800 THEN
    RAISE EXCEPTION 'invalid Drawpile contribution worker retry contract';
  END IF;

  SELECT outbox_row.* INTO candidate
  FROM rockdev.outbox AS outbox_row
  JOIN rockdev.topo_line_contributions AS contribution
    ON contribution.id = outbox_row.aggregate_id
  LEFT JOIN rockdev.adapter_command_executions AS execution
    ON execution.outbox_id = outbox_row.id
  LEFT JOIN rockdev.drawpile_command_controls AS command_control
    ON command_control.idempotency_key = execution.idempotency_key
  WHERE outbox_row.delivered_at IS NULL
    AND outbox_row.topic = 'drawpile.topo_contribution.replay'
    AND contribution.state = 'LAYER_PENDING'
    AND contribution.drawpile_layer_id IS NULL
    AND (
      execution.idempotency_key IS NULL
      OR (
        execution.state = 'RUNNING'
        AND NOT command_control.terminal
        AND execution.last_attempted_at <= now_at -
          make_interval(secs => command_control.recovery_after_seconds)
      )
      OR (
        execution.state = 'FAILED'
        AND NOT command_control.terminal
        AND execution.attempts < command_control.max_attempts
        AND execution.last_error IN (
          'agent_unavailable', 'recording_provider_unavailable',
          'unexpected_failure'
        )
        AND execution.last_attempted_at <= now_at - make_interval(
          secs => least(
            command_control.retry_max_seconds::numeric,
            command_control.retry_base_seconds::numeric *
              power(2::numeric, least(execution.attempts - 1, 20))
          )::integer
        )
      )
    )
  ORDER BY outbox_row.id
  FOR UPDATE OF outbox_row, contribution SKIP LOCKED
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN;
  END IF;
  expected_key := candidate.payload ->> 'idempotencyKey';
  expected_sha256 := encode(
    public.digest(convert_to(candidate.payload::text, 'UTF8'), 'sha256'), 'hex'
  );
  IF expected_key IS DISTINCT FROM
       'drawpile-contribution:' || candidate.aggregate_id::text THEN
    RAISE EXCEPTION 'Drawpile contribution claim identity mismatch';
  END IF;

  SELECT * INTO existing
  FROM rockdev.adapter_command_executions AS execution
  WHERE execution.outbox_id = candidate.id
  FOR UPDATE;
  claim_token := gen_random_uuid();
  IF FOUND THEN
    SELECT * INTO STRICT control
    FROM rockdev.drawpile_command_controls AS command_control
    WHERE command_control.idempotency_key = existing.idempotency_key
    FOR UPDATE;
    IF existing.idempotency_key IS DISTINCT FROM expected_key
       OR existing.adapter_key IS DISTINCT FROM 'drawpile'
       OR existing.command_topic IS DISTINCT FROM candidate.topic
       OR existing.aggregate_id IS DISTINCT FROM candidate.aggregate_id
       OR existing.payload_sha256 IS DISTINCT FROM expected_sha256
       OR control.terminal THEN
      RAISE EXCEPTION 'Drawpile contribution execution identity mismatch';
    END IF;
    IF existing.state = 'RUNNING'
       AND existing.attempts >= control.max_attempts
       AND control.stale_recovery_count >= 20 THEN
      UPDATE rockdev.adapter_command_executions
      SET state = 'FAILED', last_attempted_at = now_at,
          last_error = 'unexpected_failure', result_payload = NULL,
          completed_at = NULL
      WHERE idempotency_key = expected_key;
      UPDATE rockdev.drawpile_command_controls
      SET terminal = true, terminal_at = now_at
      WHERE idempotency_key = expected_key;
      UPDATE rockdev.outbox
      SET attempts = existing.attempts, last_error = 'unexpected_failure'
      WHERE id = candidate.id;
      UPDATE rockdev.topo_line_contributions
      SET state = 'REJECTED', rejection_code = 'unexpected_failure'
      WHERE id = candidate.aggregate_id AND state = 'LAYER_PENDING';
      INSERT INTO rockdev.drawpile_command_events (
        idempotency_key, claim_token, attempt, worker_instance_id,
        kind, failure_code, terminal
      ) VALUES (
        expected_key, control.current_claim_token, existing.attempts,
        control.current_worker_instance_id, 'FAILED',
        'unexpected_failure', true
      );
      INSERT INTO rockdev.audit_events (
        actor_service, action, target_type, target_id, detail
      ) VALUES (
        'topomare-drawpile-worker',
        'rockdev.drawpile.contribution.recovery_exhausted',
        'rockdev.topo_line_contribution', candidate.aggregate_id::text,
        jsonb_build_object(
          'schemaVersion', 1, 'idempotencyKey', expected_key,
          'attempt', existing.attempts, 'payloadSha256', expected_sha256
        )
      );
      RETURN;
    END IF;
    IF existing.state = 'RUNNING' AND existing.attempts >= control.max_attempts THEN
      attempt := existing.attempts;
    ELSE
      attempt := existing.attempts + 1;
    END IF;
    UPDATE rockdev.adapter_command_executions
    SET state = 'RUNNING', attempts = attempt, last_attempted_at = now_at,
        completed_at = NULL, last_error = NULL, result_payload = NULL
    WHERE idempotency_key = expected_key;
    UPDATE rockdev.drawpile_command_controls
    SET current_claim_token = claim_token,
        current_worker_instance_id = target_worker_instance_id,
        current_attempt = attempt,
        stale_recovery_count = CASE
          WHEN attempt = control.current_attempt
            THEN control.stale_recovery_count + 1 ELSE 0 END,
        claimed_at = now_at
    WHERE idempotency_key = expected_key;
  ELSE
    attempt := 1;
    INSERT INTO rockdev.adapter_command_executions (
      idempotency_key, outbox_id, adapter_key, command_topic,
      aggregate_id, payload_sha256, state, attempts,
      first_attempted_at, last_attempted_at
    ) VALUES (
      expected_key, candidate.id, 'drawpile', candidate.topic,
      candidate.aggregate_id, expected_sha256, 'RUNNING', 1, now_at, now_at
    );
    INSERT INTO rockdev.drawpile_command_controls (
      idempotency_key, recovery_after_seconds, max_attempts,
      retry_base_seconds, retry_max_seconds, current_claim_token,
      current_worker_instance_id, current_attempt, claimed_at
    ) VALUES (
      expected_key, target_recovery_after_seconds, target_max_attempts,
      target_retry_base_seconds, target_retry_max_seconds, claim_token,
      target_worker_instance_id, 1, now_at
    );
  END IF;
  INSERT INTO rockdev.drawpile_command_events (
    idempotency_key, claim_token, attempt, worker_instance_id, kind, terminal
  ) VALUES (
    expected_key, claim_token, attempt, target_worker_instance_id,
    'CLAIMED', false
  );
  UPDATE rockdev.outbox SET attempts = attempt, last_error = NULL
  WHERE id = candidate.id;

  outbox_id := candidate.id;
  command_topic := candidate.topic;
  aggregate_id := candidate.aggregate_id;
  idempotency_key := expected_key;
  payload := candidate.payload;
  payload_sha256 := expected_sha256;
  RETURN NEXT;
END;
$function$;

CREATE FUNCTION rockdev.fail_drawpile_contribution_command(
  target_outbox_id bigint,
  target_idempotency_key text,
  target_payload_sha256 text,
  target_attempt integer,
  target_worker_instance_id text,
  target_claim_token uuid,
  target_failure_code rockdev.drawpile_command_failure_code,
  target_retryable boolean
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  execution rockdev.adapter_command_executions%ROWTYPE;
  outbox_row rockdev.outbox%ROWTYPE;
  control rockdev.drawpile_command_controls%ROWTYPE;
  is_terminal boolean;
BEGIN
  IF target_worker_instance_id !~ '^[a-z0-9][a-z0-9._-]{0,127}$'
     OR target_payload_sha256 !~ '^[a-f0-9]{64}$'
     OR target_attempt NOT BETWEEN 1 AND 20
     OR target_retryable IS DISTINCT FROM (
       target_failure_code IN (
         'agent_unavailable', 'recording_provider_unavailable',
         'unexpected_failure'
       )
     ) THEN
    RAISE EXCEPTION 'invalid Drawpile contribution failure input';
  END IF;
  SELECT * INTO STRICT outbox_row FROM rockdev.outbox
  WHERE id = target_outbox_id FOR UPDATE;
  SELECT * INTO STRICT execution FROM rockdev.adapter_command_executions
  WHERE idempotency_key = target_idempotency_key FOR UPDATE;
  SELECT * INTO STRICT control FROM rockdev.drawpile_command_controls
  WHERE idempotency_key = target_idempotency_key FOR UPDATE;
  IF outbox_row.topic IS DISTINCT FROM 'drawpile.topo_contribution.replay'
     OR execution.outbox_id IS DISTINCT FROM outbox_row.id
     OR execution.adapter_key IS DISTINCT FROM 'drawpile'
     OR execution.command_topic IS DISTINCT FROM outbox_row.topic
     OR execution.aggregate_id IS DISTINCT FROM outbox_row.aggregate_id
     OR execution.payload_sha256 IS DISTINCT FROM target_payload_sha256
     OR outbox_row.payload ->> 'idempotencyKey' IS DISTINCT FROM target_idempotency_key
     OR target_idempotency_key IS DISTINCT FROM
       'drawpile-contribution:' || outbox_row.aggregate_id::text
     OR encode(public.digest(convert_to(outbox_row.payload::text, 'UTF8'), 'sha256'), 'hex')
       IS DISTINCT FROM target_payload_sha256 THEN
    RAISE EXCEPTION 'Drawpile contribution failure identity mismatch';
  END IF;
  IF execution.state = 'SUCCEEDED' OR control.terminal THEN
    RETURN false;
  END IF;
  IF execution.state IS DISTINCT FROM 'RUNNING'
     OR execution.attempts IS DISTINCT FROM target_attempt
     OR control.current_attempt IS DISTINCT FROM target_attempt
     OR control.current_worker_instance_id IS DISTINCT FROM target_worker_instance_id
     OR control.current_claim_token IS DISTINCT FROM target_claim_token
     OR NOT EXISTS (
       SELECT 1 FROM rockdev.drawpile_command_events AS event
       WHERE event.idempotency_key = target_idempotency_key
         AND event.claim_token = target_claim_token
         AND event.attempt = target_attempt
         AND event.worker_instance_id = target_worker_instance_id
         AND event.kind = 'CLAIMED'
     ) THEN
    RETURN false;
  END IF;
  is_terminal := NOT target_retryable OR target_attempt >= control.max_attempts;
  UPDATE rockdev.adapter_command_executions
  SET state = 'FAILED', last_attempted_at = clock_timestamp(),
      last_error = target_failure_code::text, result_payload = NULL,
      completed_at = NULL
  WHERE idempotency_key = target_idempotency_key;
  UPDATE rockdev.drawpile_command_controls
  SET terminal = is_terminal,
      terminal_at = CASE WHEN is_terminal THEN clock_timestamp() ELSE NULL END
  WHERE idempotency_key = target_idempotency_key;
  UPDATE rockdev.outbox
  SET attempts = target_attempt, last_error = target_failure_code::text
  WHERE id = target_outbox_id;
  INSERT INTO rockdev.drawpile_command_events (
    idempotency_key, claim_token, attempt, worker_instance_id,
    kind, failure_code, terminal
  ) VALUES (
    target_idempotency_key, target_claim_token, target_attempt,
    target_worker_instance_id, 'FAILED', target_failure_code, is_terminal
  );
  IF is_terminal THEN
    UPDATE rockdev.topo_line_contributions
    SET state = 'REJECTED', rejection_code = target_failure_code::text
    WHERE id = outbox_row.aggregate_id AND state = 'LAYER_PENDING';
    INSERT INTO rockdev.audit_events (
      actor_service, action, target_type, target_id, detail
    ) VALUES (
      'topomare-drawpile-worker', 'rockdev.drawpile.contribution.failed',
      'rockdev.topo_line_contribution', outbox_row.aggregate_id::text,
      jsonb_build_object(
        'schemaVersion', 1, 'idempotencyKey', target_idempotency_key,
        'attempt', target_attempt, 'failureCode', target_failure_code::text,
        'payloadSha256', target_payload_sha256
      )
    );
  END IF;
  RETURN true;
END;
$function$;

CREATE FUNCTION rockdev.complete_drawpile_topo_contribution(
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
  SELECT * INTO STRICT object_row FROM rockdev.offline_sync_objects
  WHERE batch_id = contribution.offline_batch_id
    AND object_id = contribution.recording_object_id FOR UPDATE;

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
    JOIN rockdev.development_sites AS site ON site.id = boulder.site_id
    WHERE photo.id = document.photo_id
      AND photo.deleted_at IS NULL AND blob.purged_at IS NULL
      AND submission.archived_at IS NULL AND boulder.archived_at IS NULL
      AND site.archived_at IS NULL AND site.current_state <> 'BUSTED';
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

-- The provider role can see only pending Drawpile recording objects through a
-- security-barrier projection; it receives no base-table privileges.
CREATE VIEW rockdev.recording_provider_objects
WITH (security_barrier = true)
AS
SELECT contribution.id AS contribution_id,
       object.sha256,
       object.byte_size,
       object.mime_type,
       object.bytes,
       contribution.drawpile_layer_id
FROM rockdev.topo_line_contributions AS contribution
JOIN rockdev.offline_sync_objects AS object
  ON object.batch_id = contribution.offline_batch_id
 AND object.object_id = contribution.recording_object_id
WHERE contribution.state = 'LAYER_PENDING'
  AND contribution.drawpile_layer_id IS NULL
  AND object.kind = 'DRAWPILE_RECORDING'
  AND object.mime_type = 'application/x-drawpile-recording'
  AND object.bytes IS NOT NULL
  AND object.byte_size BETWEEN 1 AND 33554432;

REVOKE ALL ON FUNCTION
  rockdev.drawpile_contribution_layer_name(text, uuid, uuid),
  rockdev.claim_next_drawpile_contribution_command(text, integer, integer, integer, integer),
  rockdev.fail_drawpile_contribution_command(bigint, text, text, integer, text, uuid, rockdev.drawpile_command_failure_code, boolean),
  rockdev.complete_drawpile_topo_contribution(bigint, text, text, integer, text, uuid, uuid, bigint, jsonb)
FROM PUBLIC;
REVOKE ALL ON TABLE rockdev.recording_provider_objects FROM PUBLIC;

DO $grant_drawpile_contribution_replay$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_drawpile_worker') THEN
    GRANT SELECT ON TABLE
      rockdev.offline_sync_objects,
      rockdev.topo_line_contributions
    TO rockdev_drawpile_worker;
    GRANT EXECUTE ON FUNCTION
      rockdev.drawpile_contribution_layer_name(text, uuid, uuid),
      rockdev.claim_next_drawpile_contribution_command(text, integer, integer, integer, integer),
      rockdev.fail_drawpile_contribution_command(bigint, text, text, integer, text, uuid, rockdev.drawpile_command_failure_code, boolean),
      rockdev.complete_drawpile_topo_contribution(bigint, text, text, integer, text, uuid, uuid, bigint, jsonb)
    TO rockdev_drawpile_worker;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_recording_provider') THEN
    GRANT USAGE ON SCHEMA rockdev TO rockdev_recording_provider;
    GRANT SELECT ON TABLE rockdev.recording_provider_objects
      TO rockdev_recording_provider;
  END IF;
END;
$grant_drawpile_contribution_replay$;

COMMENT ON VIEW rockdev.recording_provider_objects IS
  'Least-privilege projection of pending immutable Drawpile recording bytes for 120-second request-bound capabilities.';
