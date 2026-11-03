-- A retried replay crashed its claim: the bare idempotency_key was ambiguous with the
-- function's output column, and that one row then blocked every later Drawpile command.
CREATE OR REPLACE FUNCTION rockdev.claim_next_drawpile_contribution_command(target_worker_instance_id text, target_recovery_after_seconds integer, target_max_attempts integer, target_retry_base_seconds integer, target_retry_max_seconds integer)
 RETURNS TABLE(outbox_id bigint, command_topic text, aggregate_id uuid, idempotency_key text, payload jsonb, payload_sha256 text, attempt integer, claim_token uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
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
      UPDATE rockdev.adapter_command_executions AS execution
      SET state = 'FAILED', last_attempted_at = now_at,
          last_error = 'unexpected_failure', result_payload = NULL,
          completed_at = NULL
      WHERE execution.idempotency_key = expected_key;
      UPDATE rockdev.drawpile_command_controls AS command_control
      SET terminal = true, terminal_at = now_at
      WHERE command_control.idempotency_key = expected_key;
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
    UPDATE rockdev.adapter_command_executions AS execution
    SET state = 'RUNNING', attempts = attempt, last_attempted_at = now_at,
        completed_at = NULL, last_error = NULL, result_payload = NULL
    WHERE execution.idempotency_key = expected_key;
    UPDATE rockdev.drawpile_command_controls AS command_control
    SET current_claim_token = claim_token,
        current_worker_instance_id = target_worker_instance_id,
        current_attempt = attempt,
        stale_recovery_count = CASE
          WHEN attempt = control.current_attempt
            THEN control.stale_recovery_count + 1 ELSE 0 END,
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
