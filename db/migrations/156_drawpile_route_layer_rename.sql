-- Match deriveTopoLayerLabel's 120 UTF-16 unit prefix and ECMAScript trim.
CREATE FUNCTION rockdev.drawpile_route_label(problem_name text) RETURNS text
LANGUAGE plpgsql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
DECLARE
 whitespace text := chr(9)||chr(10)||chr(11)||chr(12)||chr(13)||chr(32)||chr(160)||chr(5760)||
   chr(8192)||chr(8193)||chr(8194)||chr(8195)||chr(8196)||chr(8197)||chr(8198)||chr(8199)||chr(8200)||chr(8201)||chr(8202)||
   chr(8232)||chr(8233)||chr(8239)||chr(8287)||chr(12288)||chr(65279);
 character text;
 result text := '';
 units integer := 0;
 width integer;
BEGIN
 FOREACH character IN ARRAY regexp_split_to_array(btrim(problem_name,whitespace),'') LOOP
   width := CASE WHEN ascii(character)>65535 THEN 2 ELSE 1 END;
   EXIT WHEN units+width>120;
   result := result||character; units:=units+width;
 END LOOP;
 RETURN rtrim(result,whitespace);
END $$;
REVOKE ALL ON FUNCTION rockdev.drawpile_route_label(text) FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
   GRANT EXECUTE ON FUNCTION rockdev.drawpile_route_label(text) TO rockdev_api;
 END IF;
END $$;

-- Native title changes retain original creation receipts and layer identity.
CREATE UNIQUE INDEX rockdev_drawpile_rename_outbox_key_unique
ON rockdev.outbox ((payload ->> 'idempotencyKey')) WHERE topic = 'drawpile.route_layer.rename';
ALTER TABLE rockdev.outbox ADD CONSTRAINT rockdev_drawpile_rename_key_shape CHECK (
 topic <> 'drawpile.route_layer.rename' OR (
  jsonb_typeof(payload) = 'object' AND payload ?& ARRAY['drawingDocumentId','lineId','renameId','stableCode','semanticLayerId','label','newLabel','layerName','newLayerName','idempotencyKey']
  AND payload - ARRAY['drawingDocumentId','lineId','renameId','stableCode','semanticLayerId','label','newLabel','layerName','newLayerName','idempotencyKey'] = '{}'::jsonb
  AND payload ->> 'drawingDocumentId' = aggregate_id::text
  AND payload ->> 'idempotencyKey' = 'drawpile-rename:' || (payload ->> 'renameId')
  AND payload ->> 'renameId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 )
);

CREATE FUNCTION rockdev.protect_topo_line_rename_job() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP <> 'UPDATE' THEN RAISE EXCEPTION 'rename jobs cannot be deleted or truncated'; END IF;
 IF (to_jsonb(NEW) - ARRAY['state','applied_at','receipt','receipt_sha256']) IS DISTINCT FROM
    (to_jsonb(OLD) - ARRAY['state','applied_at','receipt','receipt_sha256']) OR
    OLD.state = 'APPLIED' OR NEW.state <> 'APPLIED' OR
    NEW.receipt_sha256 IS DISTINCT FROM encode(public.digest(convert_to(NEW.receipt::text,'UTF8'),'sha256'),'hex') THEN
   RAISE EXCEPTION 'rename request identity and completed receipts are immutable';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER topo_line_rename_jobs_immutable BEFORE UPDATE OR DELETE ON rockdev.topo_line_rename_jobs
FOR EACH ROW EXECUTE FUNCTION rockdev.protect_topo_line_rename_job();
CREATE TRIGGER topo_line_rename_jobs_no_truncate BEFORE TRUNCATE ON rockdev.topo_line_rename_jobs
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.protect_topo_line_rename_job();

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
       'drawpile.route_layer.rename',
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
  ELSIF NEW.topic = 'drawpile.route_layer.rename' THEN
    IF NOT EXISTS (
      SELECT 1 FROM rockdev.topo_line_rename_jobs job
      JOIN rockdev.topo_lines line ON line.id = job.line_id
      JOIN rockdev.drawing_documents document ON document.id = line.drawing_document_id
      WHERE job.id::text = NEW.payload ->> 'renameId'
        AND job.drawing_document_id = document.id AND NEW.aggregate_id = document.id
        AND line.pending_rename_id = job.id AND job.state = 'PENDING'
        AND line.state = 'ACTIVE' AND document.state IN ('PENDING_PROVISION', 'ACTIVE')
        AND document.export_freeze_state = 'EDITABLE'
        AND line.label = job.previous_label AND rockdev.drawpile_route_label(line.problem_name) = job.requested_label
        AND line.metadata_revision >= job.metadata_revision
        AND NEW.payload = jsonb_build_object(
          'drawingDocumentId', document.id, 'lineId', line.id, 'renameId', job.id,
          'stableCode', line.stable_code, 'semanticLayerId', line.semantic_layer_id,
          'label', job.previous_label, 'newLabel', job.requested_label,
          'layerName', rockdev.drawpile_route_layer_name(line.stable_code, job.previous_label),
          'newLayerName', rockdev.drawpile_route_layer_name(line.stable_code, job.requested_label),
          'idempotencyKey', 'drawpile-rename:' || job.id::text)
    ) THEN
      RAISE EXCEPTION 'Drawpile rename outbox payload does not match its pending job';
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

CREATE OR REPLACE FUNCTION rockdev.claim_next_drawpile_command(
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
  exhausted_target_type text;
  exhausted_target_id text;
BEGIN
  IF target_worker_instance_id !~ '^[a-z0-9][a-z0-9._-]{0,127}$' THEN
    RAISE EXCEPTION 'invalid Drawpile worker instance identifier';
  END IF;
  IF target_recovery_after_seconds NOT BETWEEN 30 AND 86400
     OR target_max_attempts NOT BETWEEN 1 AND 20
     OR target_retry_base_seconds NOT BETWEEN 1 AND 86400
     OR target_retry_max_seconds NOT BETWEEN target_retry_base_seconds AND 604800 THEN
    RAISE EXCEPTION 'invalid Drawpile worker retry contract';
  END IF;

  SELECT outbox_row.* INTO candidate
  FROM rockdev.outbox AS outbox_row
  LEFT JOIN rockdev.adapter_command_executions AS execution
    ON execution.outbox_id = outbox_row.id
  LEFT JOIN rockdev.drawpile_command_controls AS command_control
    ON command_control.idempotency_key = execution.idempotency_key
  WHERE outbox_row.delivered_at IS NULL
    AND outbox_row.topic IN (
      'drawpile.document.provision',
      'drawpile.route_layer.create',
      'drawpile.route_layer.rename'
    )
    AND (
      outbox_row.topic = 'drawpile.document.provision'
      OR NOT EXISTS (
        SELECT 1
        FROM rockdev.drawing_documents AS document
        WHERE document.id = outbox_row.aggregate_id
          AND document.state = 'PENDING_PROVISION'
      )
    )
    AND (outbox_row.topic <> 'drawpile.route_layer.rename' OR EXISTS (
      SELECT 1 FROM rockdev.topo_line_rename_jobs job
      JOIN rockdev.topo_lines line ON line.id = job.line_id
      JOIN rockdev.drawing_documents document ON document.id = line.drawing_document_id
      JOIN rockdev.adapter_command_executions creation
        ON creation.idempotency_key = 'drawpile-layer:' || line.id::text
      WHERE job.id::text = outbox_row.payload ->> 'renameId'
        AND job.state = 'PENDING' AND line.pending_rename_id = job.id
        AND line.drawpile_layer_id IS NOT NULL AND creation.state = 'SUCCEEDED'
        AND document.state = 'ACTIVE' AND document.export_freeze_state = 'EDITABLE'
        AND document.drawpile_session_ulid IS NOT NULL
    ))
    AND (
      execution.idempotency_key IS NULL
      OR (
        execution.state = 'RUNNING'
        AND NOT command_control.terminal
        AND execution.last_attempted_at <=
          now_at - make_interval(secs => command_control.recovery_after_seconds)
      )
      OR (
        execution.state = 'FAILED'
        AND NOT command_control.terminal
        AND execution.attempts < command_control.max_attempts
        AND execution.last_error IN (
          'agent_unavailable',
          'media_gateway_unavailable',
          'unexpected_failure'
        )
        AND execution.last_attempted_at <= now_at - make_interval(
          secs => least(
            command_control.retry_max_seconds::numeric,
            command_control.retry_base_seconds::numeric
              * power(2::numeric, least(execution.attempts - 1, 20))
          )::integer
        )
      )
    )
  ORDER BY outbox_row.id
  FOR UPDATE OF outbox_row SKIP LOCKED
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  expected_key := candidate.payload ->> 'idempotencyKey';
  expected_sha256 := encode(
    public.digest(convert_to(candidate.payload::text, 'UTF8'), 'sha256'),
    'hex'
  );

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
      RAISE EXCEPTION 'Drawpile command execution identity mismatch';
    END IF;

    IF existing.state = 'RUNNING'
       AND existing.attempts >= control.max_attempts
       AND control.stale_recovery_count >= 20 THEN
      UPDATE rockdev.adapter_command_executions AS execution
      SET state = 'FAILED',
          last_attempted_at = now_at,
          last_error = 'unexpected_failure',
          result_payload = NULL,
          completed_at = NULL
      WHERE execution.idempotency_key = expected_key;
      UPDATE rockdev.drawpile_command_controls AS command_control
      SET terminal = true,
          terminal_at = now_at
      WHERE command_control.idempotency_key = expected_key;
      UPDATE rockdev.outbox
      SET attempts = existing.attempts,
          last_error = 'unexpected_failure'
      WHERE id = candidate.id;
      INSERT INTO rockdev.drawpile_command_events (
        idempotency_key, claim_token, attempt, worker_instance_id,
        kind, failure_code, terminal
      ) VALUES (
        expected_key, control.current_claim_token, existing.attempts,
        control.current_worker_instance_id, 'FAILED', 'unexpected_failure', true
      );
      IF candidate.topic = 'drawpile.document.provision' THEN
        UPDATE rockdev.drawing_documents
        SET state = 'FAILED',
            failure_detail = 'unexpected_failure'
        WHERE id = candidate.aggregate_id
          AND state = 'PENDING_PROVISION';
      END IF;
      exhausted_target_type := 'rockdev.drawing_document';
      exhausted_target_id := candidate.aggregate_id::text;
      IF candidate.topic = 'drawpile.route_layer.create' THEN
        SELECT line.id::text INTO exhausted_target_id
        FROM rockdev.topo_lines AS line
        WHERE line.drawing_document_id = candidate.aggregate_id
          AND line.id::text = candidate.payload ->> 'lineId';
        IF FOUND THEN
          exhausted_target_type := 'rockdev.topo_line';
        ELSE
          exhausted_target_id := candidate.aggregate_id::text;
        END IF;
      END IF;
      INSERT INTO rockdev.audit_events (
        actor_service, action, target_type, target_id, detail
      ) VALUES (
        'topomare-drawpile-worker',
        'rockdev.drawpile.command.recovery_exhausted',
        exhausted_target_type,
        exhausted_target_id,
        jsonb_build_object(
          'schemaVersion', 1,
          'commandTopic', candidate.topic,
          'idempotencyKey', expected_key,
          'attempt', existing.attempts,
          'failureCode', 'unexpected_failure',
          'payloadSha256', expected_sha256,
          'companionLookupRequired', true
        )
      );
      RETURN;
    END IF;

    IF existing.state = 'RUNNING' AND existing.attempts >= control.max_attempts THEN
      attempt := existing.attempts;
    ELSE
      attempt := existing.attempts + 1;
    END IF;
    IF attempt > control.max_attempts THEN
      RAISE EXCEPTION 'Drawpile command attempt exceeded frozen retry policy';
    END IF;
    UPDATE rockdev.adapter_command_executions AS execution
    SET state = 'RUNNING',
        attempts = attempt,
        last_attempted_at = now_at,
        completed_at = NULL,
        last_error = NULL,
        result_payload = NULL
    WHERE execution.idempotency_key = expected_key;
    UPDATE rockdev.drawpile_command_controls AS command_control
    SET current_claim_token = claim_token,
        current_worker_instance_id = target_worker_instance_id,
        current_attempt = attempt,
        stale_recovery_count = CASE
          WHEN attempt = control.current_attempt
            THEN control.stale_recovery_count + 1
          ELSE 0
        END,
        claimed_at = now_at
    WHERE command_control.idempotency_key = expected_key;
  ELSE
    attempt := 1;
    INSERT INTO rockdev.adapter_command_executions (
      idempotency_key, outbox_id, adapter_key, command_topic,
      aggregate_id, payload_sha256, state, attempts,
      first_attempted_at, last_attempted_at
    ) VALUES (
      expected_key, candidate.id, 'drawpile', candidate.topic,
      candidate.aggregate_id, expected_sha256, 'RUNNING', attempt,
      now_at, now_at
    );
    INSERT INTO rockdev.drawpile_command_controls (
      idempotency_key, recovery_after_seconds, max_attempts,
      retry_base_seconds, retry_max_seconds, current_claim_token,
      current_worker_instance_id, current_attempt, claimed_at
    ) VALUES (
      expected_key, target_recovery_after_seconds, target_max_attempts,
      target_retry_base_seconds, target_retry_max_seconds, claim_token,
      target_worker_instance_id, attempt, now_at
    );
  END IF;

  INSERT INTO rockdev.drawpile_command_events (
    idempotency_key, claim_token, attempt, worker_instance_id, kind, terminal
  ) VALUES (
    expected_key, claim_token, attempt, target_worker_instance_id, 'CLAIMED', false
  );

  UPDATE rockdev.outbox
  SET attempts = attempt,
      last_error = NULL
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

CREATE OR REPLACE FUNCTION rockdev.fail_drawpile_command(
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
  target_type text;
  safe_target_id text;
BEGIN
  IF target_worker_instance_id !~ '^[a-z0-9][a-z0-9._-]{0,127}$'
     OR target_payload_sha256 !~ '^[a-f0-9]{64}$'
     OR target_attempt NOT BETWEEN 1 AND 20
     OR target_retryable IS DISTINCT FROM (
       target_failure_code IN (
         'agent_unavailable',
         'media_gateway_unavailable',
         'unexpected_failure'
       )
     ) THEN
    RAISE EXCEPTION 'invalid Drawpile failure reconciliation input';
  END IF;

  SELECT * INTO STRICT outbox_row
  FROM rockdev.outbox
  WHERE id = target_outbox_id
  FOR UPDATE;
  SELECT * INTO STRICT execution
  FROM rockdev.adapter_command_executions
  WHERE idempotency_key = target_idempotency_key
  FOR UPDATE;
  SELECT * INTO STRICT control
  FROM rockdev.drawpile_command_controls
  WHERE idempotency_key = target_idempotency_key
  FOR UPDATE;

  IF execution.outbox_id IS DISTINCT FROM outbox_row.id
     OR execution.adapter_key IS DISTINCT FROM 'drawpile'
     OR execution.command_topic IS DISTINCT FROM outbox_row.topic
     OR outbox_row.topic NOT IN (
       'drawpile.document.provision', 'drawpile.route_layer.create', 'drawpile.route_layer.rename'
     )
     OR execution.aggregate_id IS DISTINCT FROM outbox_row.aggregate_id
     OR execution.payload_sha256 IS DISTINCT FROM target_payload_sha256
     OR outbox_row.payload ->> 'idempotencyKey' IS DISTINCT FROM target_idempotency_key
     OR encode(public.digest(convert_to(outbox_row.payload::text, 'UTF8'), 'sha256'), 'hex')
        IS DISTINCT FROM target_payload_sha256 THEN
    RAISE EXCEPTION 'Drawpile failure reconciliation identity mismatch';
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
       SELECT 1
       FROM rockdev.drawpile_command_events AS event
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
  SET state = 'FAILED',
      last_attempted_at = clock_timestamp(),
      last_error = target_failure_code::text,
      result_payload = NULL,
      completed_at = NULL
  WHERE idempotency_key = target_idempotency_key;
  UPDATE rockdev.drawpile_command_controls
  SET terminal = is_terminal,
      terminal_at = CASE WHEN is_terminal THEN clock_timestamp() ELSE NULL END
  WHERE idempotency_key = target_idempotency_key;
  UPDATE rockdev.outbox
  SET attempts = target_attempt,
      last_error = target_failure_code::text
  WHERE id = target_outbox_id;
  INSERT INTO rockdev.drawpile_command_events (
    idempotency_key, claim_token, attempt, worker_instance_id,
    kind, failure_code, terminal
  ) VALUES (
    target_idempotency_key, target_claim_token, target_attempt,
    target_worker_instance_id, 'FAILED', target_failure_code, is_terminal
  );

  IF is_terminal AND outbox_row.topic = 'drawpile.document.provision' THEN
    UPDATE rockdev.drawing_documents
    SET state = 'FAILED',
        failure_detail = target_failure_code::text
    WHERE id = outbox_row.aggregate_id
      AND state = 'PENDING_PROVISION';
  END IF;

  IF is_terminal THEN
    target_type := 'rockdev.drawing_document';
    safe_target_id := outbox_row.aggregate_id::text;
    IF outbox_row.topic = 'drawpile.route_layer.create' THEN
      SELECT line.id::text INTO safe_target_id
      FROM rockdev.topo_lines AS line
      WHERE line.drawing_document_id = outbox_row.aggregate_id
        AND line.id::text = outbox_row.payload ->> 'lineId';
      IF FOUND THEN
        target_type := 'rockdev.topo_line';
      ELSE
        safe_target_id := outbox_row.aggregate_id::text;
      END IF;
    END IF;
      INSERT INTO rockdev.audit_events (
      actor_service, action, target_type, target_id, detail
    ) VALUES (
      'topomare-drawpile-worker',
      'rockdev.drawpile.command.failed',
      target_type,
      safe_target_id,
      jsonb_build_object(
        'schemaVersion', 1,
        'commandTopic', outbox_row.topic,
        'idempotencyKey', target_idempotency_key,
        'attempt', target_attempt,
        'failureCode', target_failure_code::text,
        'terminal', true
      )
    );
  END IF;
  RETURN true;
END;
$function$;

CREATE FUNCTION rockdev.complete_drawpile_route_layer_rename(
 target_outbox_id bigint, target_idempotency_key text, target_payload_sha256 text,
 target_attempt integer, target_worker_instance_id text, target_claim_token uuid,
 target_rename_id uuid, target_session_ulid text, target_drawpile_layer_id bigint,
 target_result_payload jsonb
) RETURNS TABLE (completion_outcome rockdev.drawpile_command_completion_outcome,
                 failure_code rockdev.drawpile_command_failure_code)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
 execution rockdev.adapter_command_executions%ROWTYPE;
 outbox_row rockdev.outbox%ROWTYPE;
 control rockdev.drawpile_command_controls%ROWTYPE;
 document rockdev.drawing_documents%ROWTYPE;
 line rockdev.topo_lines%ROWTYPE;
 job rockdev.topo_line_rename_jobs%ROWTYPE;
 expected_result jsonb;
 result_sha256 text;
 available boolean;
BEGIN
 IF target_worker_instance_id IS NULL OR target_worker_instance_id !~ '^[a-z0-9][a-z0-9._-]{0,127}$'
    OR target_payload_sha256 IS NULL OR target_payload_sha256 !~ '^[a-f0-9]{64}$'
    OR target_attempt IS NULL OR target_attempt NOT BETWEEN 1 AND 20
    OR target_session_ulid IS NULL OR target_session_ulid !~ '^[0-7][0-9a-hjkmnp-tv-z]{25}$'
    OR target_drawpile_layer_id IS NULL OR target_drawpile_layer_id NOT BETWEEN 2 AND 8388607
    OR jsonb_typeof(target_result_payload) IS DISTINCT FROM 'object'
    OR octet_length(target_result_payload::text) > 65536 THEN
   RAISE EXCEPTION 'invalid Drawpile rename completion input';
 END IF;
 SELECT * INTO STRICT outbox_row FROM rockdev.outbox WHERE id=target_outbox_id FOR UPDATE;
 SELECT * INTO STRICT execution FROM rockdev.adapter_command_executions WHERE idempotency_key=target_idempotency_key FOR UPDATE;
 SELECT * INTO STRICT control FROM rockdev.drawpile_command_controls WHERE idempotency_key=target_idempotency_key FOR UPDATE;
 SELECT * INTO STRICT document FROM rockdev.drawing_documents WHERE id=outbox_row.aggregate_id FOR UPDATE;
 -- Match metadata lock order: document, line, job.
 SELECT * INTO STRICT line FROM rockdev.topo_lines WHERE id::text=outbox_row.payload->>'lineId' FOR UPDATE;
 SELECT * INTO STRICT job FROM rockdev.topo_line_rename_jobs WHERE id=target_rename_id FOR UPDATE;
 IF outbox_row.topic IS DISTINCT FROM 'drawpile.route_layer.rename'
    OR execution.outbox_id IS DISTINCT FROM outbox_row.id OR execution.adapter_key IS DISTINCT FROM 'drawpile'
    OR execution.command_topic IS DISTINCT FROM outbox_row.topic OR execution.aggregate_id IS DISTINCT FROM document.id
    OR execution.payload_sha256 IS DISTINCT FROM target_payload_sha256
    OR encode(public.digest(convert_to(outbox_row.payload::text,'UTF8'),'sha256'),'hex') IS DISTINCT FROM target_payload_sha256
    OR line.drawing_document_id IS DISTINCT FROM document.id OR job.line_id IS DISTINCT FROM line.id
    OR job.drawing_document_id IS DISTINCT FROM document.id
    OR target_idempotency_key IS DISTINCT FROM 'drawpile-rename:' || job.id::text
    OR outbox_row.payload IS DISTINCT FROM jsonb_build_object(
      'drawingDocumentId',document.id,'lineId',line.id,'renameId',job.id,
      'stableCode',line.stable_code,'semanticLayerId',line.semantic_layer_id,
      'label',job.previous_label,'newLabel',job.requested_label,
      'layerName',rockdev.drawpile_route_layer_name(line.stable_code,job.previous_label),
      'newLayerName',rockdev.drawpile_route_layer_name(line.stable_code,job.requested_label),
      'idempotencyKey',target_idempotency_key) THEN
   RAISE EXCEPTION 'Drawpile rename completion identity mismatch';
 END IF;
 expected_result := jsonb_build_object(
   'schemaVersion',1,'status','succeeded','commandTopic','drawpile.route_layer.rename',
   'idempotencyKey',target_idempotency_key,'payloadSha256',target_payload_sha256,
   'drawingDocumentId',document.id,'drawpileSessionUlid',target_session_ulid,
   'lineId',line.id,'renameId',job.id,'semanticLayerId',line.semantic_layer_id,
   'stableCode',line.stable_code,'layerName',outbox_row.payload->>'layerName',
   'newLayerName',outbox_row.payload->>'newLayerName','drawpileLayerId',target_drawpile_layer_id,
   'verification',jsonb_build_object('serverRelease','2.3.0','protocolVersion','25.1',
      'layerIdentityUnchanged',true,'artworkUnchanged',true,'accessPolicyUnchanged',true,'durableSynchronized',true));
 IF target_result_payload IS DISTINCT FROM expected_result THEN
   RAISE EXCEPTION 'Drawpile rename completion result contract mismatch';
 END IF;
 result_sha256 := encode(public.digest(convert_to(target_result_payload::text,'UTF8'),'sha256'),'hex');
 IF NOT EXISTS (SELECT 1 FROM rockdev.drawpile_command_events event WHERE
   event.idempotency_key=target_idempotency_key AND event.claim_token=target_claim_token
   AND event.attempt=target_attempt AND event.worker_instance_id=target_worker_instance_id AND event.kind='CLAIMED') THEN
   RAISE EXCEPTION 'Drawpile rename completion claim identity mismatch';
 END IF;
 IF execution.state='SUCCEEDED' THEN
   IF execution.result_payload IS DISTINCT FROM target_result_payload OR job.receipt IS DISTINCT FROM target_result_payload THEN
     RAISE EXCEPTION 'Drawpile rename completion result conflict';
   END IF;
   RETURN QUERY SELECT 'STALE'::rockdev.drawpile_command_completion_outcome,NULL::rockdev.drawpile_command_failure_code;
   RETURN;
 END IF;
 -- A superseded lease cannot acknowledge native work, even with a valid historical claim.
 IF execution.state <> 'RUNNING' OR control.terminal OR control.current_claim_token IS DISTINCT FROM target_claim_token
    OR control.current_attempt IS DISTINCT FROM target_attempt OR control.current_worker_instance_id IS DISTINCT FROM target_worker_instance_id THEN
   RETURN QUERY SELECT 'STALE'::rockdev.drawpile_command_completion_outcome,NULL::rockdev.drawpile_command_failure_code;
   RETURN;
 END IF;
 PERFORM 1 FROM rockdev.protected_photos photo
 JOIN rockdev.media_blobs blob ON blob.id=photo.blob_id
 JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
 WHERE photo.id=document.photo_id AND photo.freeze_state='FROZEN' AND photo.deleted_at IS NULL
   AND blob.id=document.background_blob_id AND blob.purged_at IS NULL AND submission.archived_at IS NULL
   AND rockdev.lock_current_media_boulder(submission.boulder_id)
 FOR UPDATE OF photo,blob,submission;
 available := FOUND;
 IF NOT available OR document.state <> 'ACTIVE' OR document.export_freeze_state <> 'EDITABLE'
    OR document.drawpile_session_ulid IS DISTINCT FROM target_session_ulid
    OR line.drawpile_layer_id IS DISTINCT FROM target_drawpile_layer_id OR line.state <> 'ACTIVE'
    OR line.pending_rename_id IS DISTINCT FROM job.id OR job.state <> 'PENDING'
    OR line.label IS DISTINCT FROM job.previous_label OR rockdev.drawpile_route_label(line.problem_name) IS DISTINCT FROM job.requested_label
    OR line.metadata_revision < job.metadata_revision THEN
   UPDATE rockdev.adapter_command_executions SET state='FAILED', last_attempted_at=clock_timestamp(),
     last_error='command_identity_mismatch', result_payload=target_result_payload WHERE idempotency_key=target_idempotency_key;
   UPDATE rockdev.drawpile_command_controls SET terminal=true,terminal_at=clock_timestamp() WHERE idempotency_key=target_idempotency_key;
   INSERT INTO rockdev.drawpile_command_events(idempotency_key,claim_token,attempt,worker_instance_id,kind,failure_code,terminal,result_payload_sha256)
    VALUES(target_idempotency_key,target_claim_token,target_attempt,target_worker_instance_id,'ORPHANED','command_identity_mismatch',true,result_sha256);
   RETURN QUERY SELECT 'ORPHANED'::rockdev.drawpile_command_completion_outcome,'command_identity_mismatch'::rockdev.drawpile_command_failure_code;
   RETURN;
 END IF;
 UPDATE rockdev.topo_line_rename_jobs SET state='APPLIED',applied_at=clock_timestamp(),receipt=target_result_payload,receipt_sha256=result_sha256 WHERE id=job.id;
 UPDATE rockdev.topo_lines SET label=job.requested_label,pending_rename_id=NULL WHERE id=line.id;
 UPDATE rockdev.adapter_command_executions SET state='SUCCEEDED',completed_at=clock_timestamp(),last_error=NULL,result_payload=target_result_payload WHERE idempotency_key=target_idempotency_key;
 UPDATE rockdev.drawpile_command_controls SET terminal=true,terminal_at=clock_timestamp() WHERE idempotency_key=target_idempotency_key;
 UPDATE rockdev.outbox SET delivered_at=clock_timestamp(),last_error=NULL WHERE id=target_outbox_id;
 INSERT INTO rockdev.drawpile_command_events(idempotency_key,claim_token,attempt,worker_instance_id,kind,terminal,result_payload_sha256)
  VALUES(target_idempotency_key,target_claim_token,target_attempt,target_worker_instance_id,'SUCCEEDED',true,result_sha256);
 INSERT INTO rockdev.audit_events(actor_service,action,target_type,target_id,detail)
  VALUES('topomare-drawpile-worker','rockdev.drawpile.route_layer.renamed','rockdev.topo_line',line.id::text,
    jsonb_build_object('renameId',job.id,'resultPayloadSha256',result_sha256));
 RETURN QUERY SELECT 'APPLIED'::rockdev.drawpile_command_completion_outcome,NULL::rockdev.drawpile_command_failure_code;
END $$;
REVOKE ALL ON FUNCTION rockdev.protect_topo_line_rename_job(),
 rockdev.complete_drawpile_route_layer_rename(bigint,text,text,integer,text,uuid,uuid,text,bigint,jsonb) FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='rockdev_drawpile_worker') THEN
   GRANT SELECT ON rockdev.topo_line_rename_jobs TO rockdev_drawpile_worker;
   GRANT EXECUTE ON FUNCTION rockdev.complete_drawpile_route_layer_rename(bigint,text,text,integer,text,uuid,uuid,text,bigint,jsonb) TO rockdev_drawpile_worker;
 END IF;
END $$;


-- Only a completed native receipt may advance the acknowledged native title.
CREATE FUNCTION rockdev.protect_topo_line_native_label() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.label IS DISTINCT FROM OLD.label OR (OLD.pending_rename_id IS NOT NULL AND NEW.pending_rename_id IS DISTINCT FROM OLD.pending_rename_id) THEN
   IF NOT EXISTS (SELECT 1 FROM rockdev.topo_line_rename_jobs job
     WHERE job.id=OLD.pending_rename_id AND job.line_id=OLD.id AND job.state='APPLIED'
       AND job.previous_label=OLD.label AND job.requested_label=NEW.label AND NEW.pending_rename_id IS NULL) THEN
     RAISE EXCEPTION 'native label requires an acknowledged rename receipt';
   END IF;
 END IF;
 IF NEW.pending_rename_id IS NOT NULL AND NEW.pending_rename_id IS DISTINCT FROM OLD.pending_rename_id THEN
   IF OLD.pending_rename_id IS NOT NULL OR NOT EXISTS (
     SELECT 1 FROM rockdev.topo_line_rename_jobs job
     JOIN rockdev.drawing_documents document ON document.id=job.drawing_document_id
     WHERE job.id=NEW.pending_rename_id AND job.line_id=NEW.id AND job.state='PENDING'
       AND document.id=NEW.drawing_document_id AND document.export_freeze_state='EDITABLE'
       AND job.previous_label=NEW.label AND job.requested_label=rockdev.drawpile_route_label(NEW.problem_name)
       AND job.metadata_revision=NEW.metadata_revision) THEN
     RAISE EXCEPTION 'pending native rename does not match line metadata';
   END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER topo_line_native_label_guard BEFORE UPDATE ON rockdev.topo_lines
FOR EACH ROW EXECUTE FUNCTION rockdev.protect_topo_line_native_label();
REVOKE ALL ON FUNCTION rockdev.protect_topo_line_native_label() FROM PUBLIC;

-- A late replay of the original creation acknowledgment retains its original title.
CREATE OR REPLACE FUNCTION rockdev.complete_drawpile_route_layer(
  target_outbox_id bigint,
  target_idempotency_key text,
  target_payload_sha256 text,
  target_attempt integer,
  target_worker_instance_id text,
  target_claim_token uuid,
  target_line_id uuid,
  target_session_ulid text,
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
  document rockdev.drawing_documents%ROWTYPE;
  line rockdev.topo_lines%ROWTYPE;
  expected_result_payload jsonb;
  result_sha256 text;
  domain_available boolean;
  orphan_code rockdev.drawpile_command_failure_code;
BEGIN
  IF target_worker_instance_id !~ '^[a-z0-9][a-z0-9._-]{0,127}$'
     OR target_payload_sha256 !~ '^[a-f0-9]{64}$'
     OR target_attempt NOT BETWEEN 1 AND 20
     OR target_session_ulid !~ '^[0-7][0-9a-hjkmnp-tv-z]{25}$'
     OR target_drawpile_layer_id NOT BETWEEN 1 AND 8388607
     OR jsonb_typeof(target_result_payload) IS DISTINCT FROM 'object'
     OR octet_length(convert_to(target_result_payload::text, 'UTF8')) > 65536 THEN
    RAISE EXCEPTION 'invalid Drawpile route-layer completion input';
  END IF;

  SELECT * INTO STRICT outbox_row
  FROM rockdev.outbox
  WHERE id = target_outbox_id
  FOR UPDATE;
  SELECT * INTO STRICT execution
  FROM rockdev.adapter_command_executions
  WHERE idempotency_key = target_idempotency_key
  FOR UPDATE;
  SELECT * INTO STRICT control
  FROM rockdev.drawpile_command_controls
  WHERE idempotency_key = target_idempotency_key
  FOR UPDATE;
  SELECT * INTO STRICT document
  FROM rockdev.drawing_documents
  WHERE id = outbox_row.aggregate_id
  FOR UPDATE;
  SELECT * INTO STRICT line
  FROM rockdev.topo_lines
  WHERE id = target_line_id
  FOR UPDATE;

  IF outbox_row.topic IS DISTINCT FROM 'drawpile.route_layer.create'
     OR execution.outbox_id IS DISTINCT FROM outbox_row.id
     OR execution.adapter_key IS DISTINCT FROM 'drawpile'
     OR execution.command_topic IS DISTINCT FROM outbox_row.topic
     OR execution.aggregate_id IS DISTINCT FROM document.id
     OR execution.payload_sha256 IS DISTINCT FROM target_payload_sha256
     OR encode(public.digest(convert_to(outbox_row.payload::text, 'UTF8'), 'sha256'), 'hex')
        IS DISTINCT FROM target_payload_sha256
     OR outbox_row.payload ->> 'drawingDocumentId' IS DISTINCT FROM document.id::text
     OR outbox_row.payload ->> 'lineId' IS DISTINCT FROM line.id::text
     OR outbox_row.payload ->> 'semanticLayerId' IS DISTINCT FROM line.semantic_layer_id::text
     OR outbox_row.payload ->> 'stableCode' IS DISTINCT FROM line.stable_code
     OR (execution.state <> 'SUCCEEDED' AND outbox_row.payload ->> 'label' IS DISTINCT FROM line.label)
     OR outbox_row.payload ->> 'brushPolicy' IS DISTINCT FROM line.brush_policy
     OR outbox_row.payload ->> 'layerName' IS DISTINCT FROM
        rockdev.drawpile_route_layer_name(line.stable_code, outbox_row.payload ->> 'label')
     OR outbox_row.payload ->> 'idempotencyKey' IS DISTINCT FROM target_idempotency_key
     OR target_idempotency_key IS DISTINCT FROM 'drawpile-layer:' || line.id::text
     OR line.drawing_document_id IS DISTINCT FROM document.id THEN
    RAISE EXCEPTION 'Drawpile route-layer completion identity mismatch';
  END IF;

  expected_result_payload := jsonb_build_object(
    'schemaVersion', 1,
    'status', 'succeeded',
    'commandTopic', 'drawpile.route_layer.create',
    'idempotencyKey', target_idempotency_key,
    'payloadSha256', target_payload_sha256,
    'drawingDocumentId', document.id,
    'drawpileSessionUlid', target_session_ulid,
    'lineId', line.id,
    'semanticLayerId', line.semantic_layer_id,
    'stableCode', line.stable_code,
    'layerName', outbox_row.payload ->> 'layerName',
    'drawpileLayerId', target_drawpile_layer_id,
    'verification', jsonb_build_object(
      'serverRelease', '2.3.0',
      'protocolVersion', '25.1',
      'layerIdUnique', true,
      'photoLayerUnchanged', true,
      'brushPolicy', 'AUTHENTICATED_ROUTE_BRUSH_ONLY',
      'structuralWritesOperatorOnly', true,
      'automaticHistoryReset', false
    )
  );
  IF target_result_payload IS DISTINCT FROM expected_result_payload THEN
    RAISE EXCEPTION 'Drawpile route-layer completion result contract mismatch';
  END IF;
  result_sha256 := encode(
    public.digest(convert_to(target_result_payload::text, 'UTF8'), 'sha256'),
    'hex'
  );

  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.drawpile_command_events AS event
    WHERE event.idempotency_key = target_idempotency_key
      AND event.claim_token = target_claim_token
      AND event.attempt = target_attempt
      AND event.worker_instance_id = target_worker_instance_id
      AND event.kind = 'CLAIMED'
  ) THEN
    RAISE EXCEPTION 'Drawpile route-layer completion claim identity mismatch';
  END IF;

  IF execution.state = 'SUCCEEDED' THEN
    IF execution.result_payload IS DISTINCT FROM target_result_payload
       OR line.drawpile_layer_id IS DISTINCT FROM target_drawpile_layer_id
       OR document.drawpile_session_ulid IS DISTINCT FROM target_session_ulid THEN
      RAISE EXCEPTION 'Drawpile route-layer completion result conflict';
    END IF;
    completion_outcome := 'STALE';
    failure_code := NULL;
    RETURN NEXT;
    RETURN;
  END IF;
  IF execution.result_payload IS NOT NULL THEN
    IF execution.result_payload IS DISTINCT FROM target_result_payload THEN
      RAISE EXCEPTION 'Drawpile route-layer terminal result conflict';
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
    UPDATE rockdev.adapter_command_executions
    SET last_attempted_at = clock_timestamp(),
        result_payload = target_result_payload
    WHERE idempotency_key = target_idempotency_key;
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
      'rockdev.drawpile.command.orphaned_result',
      'rockdev.topo_line',
      line.id::text,
      jsonb_build_object(
        'schemaVersion', 1,
        'commandTopic', outbox_row.topic,
        'drawingDocumentId', document.id,
        'semanticLayerId', line.semantic_layer_id,
        'idempotencyKey', target_idempotency_key,
        'attempt', target_attempt,
        'failureCode', orphan_code::text,
        'drawpileSessionUlid', target_session_ulid,
        'drawpileLayerId', target_drawpile_layer_id,
        'payloadSha256', target_payload_sha256,
        'resultPayloadSha256', result_sha256,
        'lateAfterTerminal', true,
        'cleanupRequired', true
      )
    );
    completion_outcome := 'ORPHANED';
    failure_code := orphan_code;
    RETURN NEXT;
    RETURN;
  END IF;
  IF execution.state NOT IN ('RUNNING', 'FAILED') OR control.terminal THEN
    completion_outcome := 'STALE';
    failure_code := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  PERFORM 1
  FROM rockdev.protected_photos AS photo
  JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
  JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
  JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
  WHERE photo.id = document.photo_id
    AND photo.freeze_state = 'FROZEN'
    AND photo.deleted_at IS NULL
    AND blob.id = document.background_blob_id
    AND blob.purged_at IS NULL
    AND submission.archived_at IS NULL
    AND rockdev.lock_current_media_boulder(boulder.id)
  FOR UPDATE OF photo, blob, submission, boulder;
  domain_available := FOUND;

  IF NOT domain_available THEN
    orphan_code := 'drawing_unavailable';
  ELSIF document.state IS DISTINCT FROM 'ACTIVE'
     OR document.export_freeze_state IS DISTINCT FROM 'EDITABLE'
     OR document.drawpile_session_ulid IS DISTINCT FROM target_session_ulid
     OR document.drawpile_photo_layer_id IS NULL
     OR document.drawpile_photo_layer_id = target_drawpile_layer_id
     OR line.state IS DISTINCT FROM 'ACTIVE'
     OR line.brush_policy IS DISTINCT FROM 'AUTHENTICATED_ROUTE_BRUSH_ONLY'
     OR line.drawpile_layer_id IS NOT NULL
     OR EXISTS (
       SELECT 1
       FROM rockdev.topo_lines AS other_line
       WHERE other_line.drawing_document_id = document.id
         AND other_line.drawpile_layer_id = target_drawpile_layer_id
         AND other_line.id <> line.id
     ) THEN
    orphan_code := 'command_identity_mismatch';
  ELSE
    orphan_code := NULL;
  END IF;

  IF orphan_code IS NOT NULL THEN
    UPDATE rockdev.adapter_command_executions
    SET state = 'FAILED',
        last_attempted_at = clock_timestamp(),
        last_error = orphan_code::text,
        result_payload = target_result_payload,
        completed_at = NULL
    WHERE idempotency_key = target_idempotency_key;
    UPDATE rockdev.drawpile_command_controls
    SET terminal = true,
        terminal_at = clock_timestamp()
    WHERE idempotency_key = target_idempotency_key;
    UPDATE rockdev.outbox
    SET attempts = greatest(attempts, target_attempt),
        last_error = orphan_code::text
    WHERE id = target_outbox_id;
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
      'rockdev.drawpile.command.orphaned_result',
      'rockdev.topo_line',
      line.id::text,
      jsonb_build_object(
        'schemaVersion', 1,
        'commandTopic', outbox_row.topic,
        'drawingDocumentId', document.id,
        'semanticLayerId', line.semantic_layer_id,
        'idempotencyKey', target_idempotency_key,
        'attempt', target_attempt,
        'failureCode', orphan_code::text,
        'drawpileSessionUlid', target_session_ulid,
        'drawpileLayerId', target_drawpile_layer_id,
        'payloadSha256', target_payload_sha256,
        'resultPayloadSha256', result_sha256,
        'cleanupRequired', true
      )
    );
    completion_outcome := 'ORPHANED';
    failure_code := orphan_code;
    RETURN NEXT;
    RETURN;
  END IF;

  UPDATE rockdev.topo_lines
  SET drawpile_layer_id = target_drawpile_layer_id
  WHERE id = line.id;
  UPDATE rockdev.adapter_command_executions
  SET state = 'SUCCEEDED',
      completed_at = clock_timestamp(),
      last_error = NULL,
      result_payload = target_result_payload
  WHERE idempotency_key = target_idempotency_key;
  UPDATE rockdev.drawpile_command_controls
  SET terminal = true,
      terminal_at = clock_timestamp()
  WHERE idempotency_key = target_idempotency_key;
  UPDATE rockdev.outbox
  SET delivered_at = clock_timestamp(),
      attempts = greatest(attempts, target_attempt),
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
    actor_service, action, target_type, target_id, detail
  ) VALUES (
    'topomare-drawpile-worker',
    'rockdev.drawpile.route_layer.provisioned',
    'rockdev.topo_line',
    line.id::text,
    jsonb_build_object(
      'schemaVersion', 1,
      'drawingDocumentId', document.id,
      'semanticLayerId', line.semantic_layer_id,
      'idempotencyKey', target_idempotency_key,
      'attempt', target_attempt,
      'drawpileSessionUlid', target_session_ulid,
      'drawpileLayerId', target_drawpile_layer_id,
      'payloadSha256', target_payload_sha256,
      'resultPayloadSha256', result_sha256
    )
  );
  completion_outcome := 'APPLIED';
  failure_code := NULL;
  RETURN NEXT;
END;
$function$;
