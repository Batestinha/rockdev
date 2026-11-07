-- An operator may authorize one additional provisioning attempt after a verified
-- transport outage. Preserve the frozen policy, attempts and terminal events.
CREATE TABLE rockdev.native_provision_retry_grants (
  operation_id uuid PRIMARY KEY,
  idempotency_key text UNIQUE NOT NULL REFERENCES rockdev.adapter_command_executions(idempotency_key),
  transaction_id bigint NOT NULL,
  maximum_attempt integer NOT NULL CHECK (maximum_attempt BETWEEN 2 AND 20),
  evidence_sha256 text NOT NULL CHECK (evidence_sha256 ~ '^[a-f0-9]{64}$'),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 20 AND 1000),
  canonical_id text NOT NULL,
  previous_control jsonb NOT NULL,
  previous_execution jsonb NOT NULL,
  previous_document jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER native_provision_retry_grants_immutable BEFORE UPDATE OR DELETE
  ON rockdev.native_provision_retry_grants FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER native_provision_retry_grants_no_truncate BEFORE TRUNCATE
  ON rockdev.native_provision_retry_grants FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();
REVOKE ALL ON rockdev.native_provision_retry_grants FROM PUBLIC;
GRANT SELECT ON rockdev.native_provision_retry_grants TO rockdev_operator;

CREATE FUNCTION rockdev.native_provision_attempt_limit(target_key text, frozen_limit integer) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT coalesce((SELECT maximum_attempt FROM rockdev.native_provision_retry_grants
   WHERE idempotency_key=target_key AND (previous_control->>'max_attempts')::integer=frozen_limit),frozen_limit)
$$;
REVOKE ALL ON FUNCTION rockdev.native_provision_attempt_limit(text,integer) FROM PUBLIC;

-- The row-local check remains bounded. A separate guard requires the immutable
-- grant for the extra attempt; no application role can create such a grant.
DO $migration$
DECLARE constraint_name text;
BEGIN
 SELECT conname INTO STRICT constraint_name FROM pg_constraint
 WHERE conrelid='rockdev.drawpile_command_controls'::regclass AND contype='c'
   AND pg_get_constraintdef(oid)='CHECK ((current_attempt <= max_attempts))';
 EXECUTE format('ALTER TABLE rockdev.drawpile_command_controls DROP CONSTRAINT %I',constraint_name);
END $migration$;
ALTER TABLE rockdev.drawpile_command_controls ADD CONSTRAINT drawpile_attempt_within_single_grant
 CHECK (current_attempt <= max_attempts+1);
CREATE FUNCTION rockdev.require_native_provision_retry_grant() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.current_attempt>rockdev.native_provision_attempt_limit(NEW.idempotency_key,NEW.max_attempts) THEN
   RAISE EXCEPTION 'Drawpile command attempt requires an explicit retry grant';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER drawpile_attempt_requires_grant BEFORE INSERT OR UPDATE
 ON rockdev.drawpile_command_controls FOR EACH ROW EXECUTE FUNCTION rockdev.require_native_provision_retry_grant();

DO $migration$
DECLARE definition text; original text; guard record;
BEGIN
 FOR guard IN SELECT * FROM (VALUES
   ('prevent_drawpile_control_policy_mutation','previous_control',
    'OLD.terminal AND NOT NEW.terminal AND NEW.terminal_at IS NULL AND (to_jsonb(NEW)-ARRAY[''terminal'',''terminal_at''])=(to_jsonb(OLD)-ARRAY[''terminal'',''terminal_at''])'),
   ('prevent_drawing_provisioning_regression','previous_document',
    'OLD.state=''FAILED'' AND NEW.state=''PENDING_PROVISION'' AND NEW.failure_detail IS NULL AND (to_jsonb(NEW)-ARRAY[''state'',''failure_detail''])=(to_jsonb(OLD)-ARRAY[''state'',''failure_detail''])')
 ) AS definitions(name,snapshot,condition) LOOP
   SELECT pg_get_functiondef(('rockdev.'||guard.name||'()')::regprocedure) INTO definition;
   IF position('BEGIN' IN definition)=0 THEN RAISE EXCEPTION 'Native lifecycle guard not found'; END IF;
   definition:=regexp_replace(definition,'BEGIN','BEGIN'||chr(10)||format(
     'IF TG_OP=''UPDATE'' AND (%s) AND EXISTS(SELECT 1 FROM rockdev.native_provision_retry_grants r WHERE r.transaction_id=txid_current() AND r.%I=to_jsonb(OLD)) THEN RETURN NEW; END IF;',
     guard.condition,guard.snapshot));
   EXECUTE definition;
 END LOOP;

 SELECT pg_get_functiondef('rockdev.claim_next_drawpile_command(text,integer,integer,integer,integer)'::regprocedure) INTO original;
 definition:=replace(original,'execution.attempts < command_control.max_attempts',
   'execution.attempts < rockdev.native_provision_attempt_limit(command_control.idempotency_key,command_control.max_attempts)');
 definition:=replace(definition,'existing.attempts >= control.max_attempts',
   'existing.attempts >= rockdev.native_provision_attempt_limit(control.idempotency_key,control.max_attempts)');
 definition:=replace(definition,'attempt > control.max_attempts',
   'attempt > rockdev.native_provision_attempt_limit(control.idempotency_key,control.max_attempts)');
 IF definition=original OR position('execution.attempts < command_control.max_attempts' IN definition)>0
   OR position('existing.attempts >= control.max_attempts' IN definition)>0
   OR position('attempt > control.max_attempts' IN definition)>0
 THEN RAISE EXCEPTION 'Native provisioning claim policy not found'; END IF;
 EXECUTE definition;
 -- The existing failure function already terminates an attempt above the
 -- original limit. A failed additional attempt cannot silently retry again.
END $migration$;

CREATE FUNCTION rockdev.grant_native_provision_retry(target_operation uuid,target_key text,
 target_evidence_sha256 text,target_reason text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE execution rockdev.adapter_command_executions%ROWTYPE;
 control rockdev.drawpile_command_controls%ROWTYPE; command rockdev.outbox%ROWTYPE;
 document rockdev.drawing_documents%ROWTYPE; canonical text; physical uuid;
BEGIN
 IF target_operation IS NULL OR target_key IS NULL OR target_evidence_sha256 IS NULL
   OR target_evidence_sha256!~'^[a-f0-9]{64}$' OR target_reason IS NULL
   OR char_length(target_reason) NOT BETWEEN 20 AND 1000 THEN
   RAISE EXCEPTION 'Explicit outage recovery evidence required';
 END IF;
 IF EXISTS(SELECT 1 FROM rockdev.native_provision_retry_grants WHERE operation_id=target_operation
   AND idempotency_key=target_key AND evidence_sha256=target_evidence_sha256 AND reason=target_reason) THEN RETURN false; END IF;
 SELECT * INTO STRICT execution FROM rockdev.adapter_command_executions WHERE idempotency_key=target_key FOR UPDATE;
 SELECT * INTO STRICT control FROM rockdev.drawpile_command_controls WHERE idempotency_key=target_key FOR UPDATE;
 SELECT * INTO STRICT command FROM rockdev.outbox WHERE id=execution.outbox_id FOR UPDATE;
 IF execution.adapter_key<>'drawpile' OR execution.state<>'FAILED' OR execution.last_error<>'agent_unavailable'
   OR execution.result_payload IS NOT NULL OR execution.completed_at IS NOT NULL
   OR NOT control.terminal OR execution.attempts<>control.max_attempts OR control.max_attempts>=20
   OR control.current_attempt<>execution.attempts OR command.delivered_at IS NOT NULL
   OR command.topic<>'drawpile.document.provision'
   OR EXISTS(SELECT 1 FROM rockdev.native_provision_retry_grants WHERE idempotency_key=target_key)
 THEN RAISE EXCEPTION 'Native provisioning is not an exhausted transport failure'; END IF;
 SELECT * INTO STRICT document FROM rockdev.drawing_documents WHERE id=command.aggregate_id FOR UPDATE;
 IF document.state<>'FAILED' OR document.failure_detail<>'agent_unavailable'
   OR document.archived_at IS NOT NULL OR document.export_freeze_state<>'EDITABLE'
   OR document.drawpile_session_ulid IS NOT NULL
 THEN RAISE EXCEPTION 'Native drawing is not eligible for transport recovery'; END IF;
 SELECT submission.boulder_id INTO physical FROM rockdev.protected_photos photo
   JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
   JOIN rockdev.media_blobs blob ON blob.id=photo.blob_id
   WHERE photo.id=document.photo_id AND photo.deleted_at IS NULL AND submission.archived_at IS NULL AND blob.purged_at IS NULL;
 IF physical IS NULL OR NOT EXISTS(SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton
   AND ready AND configured AND refreshed_at>clock_timestamp()-interval '60 seconds')
 THEN RAISE EXCEPTION 'Fresh canonical media dependency required'; END IF;
 SELECT c.id INTO canonical FROM rockdev.climbing_cache c WHERE (c.id=physical::text OR physical::text=ANY(c.aliases))
   AND c.available AND c.record->>'kind' IN ('BOULDER','LOW_CLIFF') AND c.record->>'stage'<>'ARCHIVED';
 IF canonical IS NULL THEN RAISE EXCEPTION 'Physical owner is unavailable'; END IF;
 INSERT INTO rockdev.native_provision_retry_grants(operation_id,idempotency_key,transaction_id,maximum_attempt,
   evidence_sha256,reason,canonical_id,previous_control,previous_execution,previous_document)
 VALUES(target_operation,target_key,txid_current(),execution.attempts+1,target_evidence_sha256,target_reason,
   canonical,to_jsonb(control),to_jsonb(execution),to_jsonb(document));
 UPDATE rockdev.drawing_documents SET state='PENDING_PROVISION',failure_detail=NULL WHERE id=document.id;
 UPDATE rockdev.drawpile_command_controls SET terminal=false,terminal_at=NULL WHERE idempotency_key=target_key;
 INSERT INTO rockdev.audit_events(actor_service,action,target_type,target_id,detail)
 VALUES('native-provision-recovery','rockdev.drawpile.provision_retry_granted','rockdev.drawing_document',document.id::text,
   jsonb_build_object('operationId',target_operation,'command',target_key,'maximumAttempt',execution.attempts+1,
     'evidenceSha256',target_evidence_sha256,'reason',target_reason));
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION rockdev.grant_native_provision_retry(uuid,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rockdev.grant_native_provision_retry(uuid,text,text,text) TO rockdev_operator;
