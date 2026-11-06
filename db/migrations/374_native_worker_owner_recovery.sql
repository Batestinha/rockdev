-- Drawpile reads the owner-backed native binding, just like the photo service.
GRANT SELECT ON rockdev.media_boulders TO rockdev_drawpile_worker;
GRANT EXECUTE ON FUNCTION rockdev.media_boulder(uuid) TO rockdev_drawpile_worker;

-- The completion functions also lock the physical reference. That reference
-- now lives in the binding table; lock it and keep the owner availability check.
DO $migration$
DECLARE signature text; definition text; rewritten text;
BEGIN
 FOREACH signature IN ARRAY ARRAY[
  'rockdev.complete_drawpile_document_provision_legacy_evidence(bigint,text,text,integer,text,uuid,text,bigint,jsonb)',
  'rockdev.complete_drawpile_route_layer_legacy_evidence(bigint,text,text,integer,text,uuid,uuid,text,bigint,jsonb)',
  'rockdev.complete_drawpile_topo_contribution_legacy_evidence(bigint,text,text,integer,text,uuid,uuid,bigint,jsonb)'
 ] LOOP
  SELECT pg_get_functiondef(signature::regprocedure) INTO definition;
  rewritten:=replace(definition,'JOIN rockdev.boulders AS boulder','JOIN rockdev.climbing_media_bindings AS boulder');
  IF rewritten=definition OR position('rockdev.lock_current_media_boulder(boulder.id)' IN rewritten)=0 THEN
   RAISE EXCEPTION 'Native completion dependency check missing: %',signature;
  END IF;
  EXECUTE rewritten;
 END LOOP;
END $migration$;

-- A legacy-table lookup incorrectly terminated commands for owner-only places.
-- Retain every original failure, claim, policy and payload before reopening the
-- same command. Only the operator can request this narrowly checked recovery.
CREATE TABLE rockdev.native_owner_command_recoveries (
  operation_id uuid PRIMARY KEY,
  idempotency_key text UNIQUE NOT NULL REFERENCES rockdev.adapter_command_executions(idempotency_key),
  transaction_id bigint NOT NULL,
  canonical_id text NOT NULL,
  previous_control jsonb NOT NULL,
  previous_execution jsonb NOT NULL,
  previous_document jsonb NOT NULL,
  previous_contribution jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER native_owner_command_recoveries_immutable BEFORE UPDATE OR DELETE
  ON rockdev.native_owner_command_recoveries FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER native_owner_command_recoveries_no_truncate BEFORE TRUNCATE
  ON rockdev.native_owner_command_recoveries FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();
REVOKE ALL ON rockdev.native_owner_command_recoveries FROM PUBLIC;
GRANT SELECT ON rockdev.native_owner_command_recoveries TO rockdev_operator;

-- Existing lifecycle guards still govern every ordinary mutation. The recovery
-- journal permits only these exact field transitions in its own transaction.
DO $migration$
DECLARE definition text; guard record;
BEGIN
 FOR guard IN SELECT * FROM (VALUES
   ('prevent_drawpile_control_policy_mutation','previous_control',
    'OLD.terminal AND NOT NEW.terminal AND NEW.terminal_at IS NULL AND (to_jsonb(NEW)-ARRAY[''terminal'',''terminal_at''])=(to_jsonb(OLD)-ARRAY[''terminal'',''terminal_at''])'),
   ('prevent_drawing_provisioning_regression','previous_document',
    'OLD.state=''FAILED'' AND NEW.state=''PENDING_PROVISION'' AND NEW.failure_detail IS NULL AND (to_jsonb(NEW)-ARRAY[''state'',''failure_detail''])=(to_jsonb(OLD)-ARRAY[''state'',''failure_detail''])'),
   ('protect_topo_line_contribution','previous_contribution',
    'OLD.state=''REJECTED'' AND NEW.state=''LAYER_PENDING'' AND NEW.rejection_code IS NULL AND (to_jsonb(NEW)-ARRAY[''state'',''rejection_code''])=(to_jsonb(OLD)-ARRAY[''state'',''rejection_code''])')
 ) AS definitions(name,snapshot,condition) LOOP
   SELECT pg_get_functiondef(('rockdev.'||guard.name||'()')::regprocedure) INTO definition;
   IF position('BEGIN' IN definition)=0 THEN RAISE EXCEPTION 'Native lifecycle guard not found'; END IF;
   definition:=regexp_replace(definition,'BEGIN','BEGIN'||chr(10)||format(
     'IF TG_OP=''UPDATE'' AND (%s) AND EXISTS(SELECT 1 FROM rockdev.native_owner_command_recoveries r WHERE r.transaction_id=txid_current() AND r.%I=to_jsonb(OLD)) THEN RETURN NEW; END IF;',
     guard.condition,guard.snapshot));
   EXECUTE definition;
   EXECUTE format('ALTER FUNCTION rockdev.%I() SECURITY DEFINER SET search_path=pg_catalog',guard.name);
 END LOOP;
END $migration$;

CREATE FUNCTION rockdev.recover_native_owner_command(target_operation uuid,target_key text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE execution rockdev.adapter_command_executions%ROWTYPE;
  control rockdev.drawpile_command_controls%ROWTYPE; command rockdev.outbox%ROWTYPE;
  document rockdev.drawing_documents%ROWTYPE; contribution rockdev.topo_line_contributions%ROWTYPE;
  canonical text; physical uuid;
BEGIN
 IF EXISTS(SELECT 1 FROM rockdev.native_owner_command_recoveries WHERE operation_id=target_operation AND idempotency_key=target_key) THEN RETURN false; END IF;
 SELECT * INTO STRICT execution FROM rockdev.adapter_command_executions WHERE idempotency_key=target_key FOR UPDATE;
 SELECT * INTO STRICT control FROM rockdev.drawpile_command_controls WHERE idempotency_key=target_key FOR UPDATE;
 SELECT * INTO STRICT command FROM rockdev.outbox WHERE id=execution.outbox_id FOR UPDATE;
 IF execution.adapter_key<>'drawpile' OR execution.state<>'FAILED' OR execution.last_error<>'drawing_unavailable'
   OR execution.result_payload IS NOT NULL OR execution.completed_at IS NOT NULL
   OR NOT control.terminal OR execution.attempts>=control.max_attempts OR command.delivered_at IS NOT NULL
   OR command.topic NOT IN ('drawpile.document.provision','drawpile.route_layer.create','drawpile.route_layer.rename','drawpile.topo_contribution.replay')
 THEN RAISE EXCEPTION 'Native command is not a recoverable owner lookup failure'; END IF;
 SELECT * INTO STRICT document FROM rockdev.drawing_documents WHERE id=(command.payload->>'drawingDocumentId')::uuid FOR UPDATE;
 IF document.state NOT IN ('ACTIVE','FAILED') OR document.archived_at IS NOT NULL OR document.export_freeze_state<>'EDITABLE'
   OR (document.state='FAILED' AND (command.topic<>'drawpile.document.provision' OR document.failure_detail<>'drawing_unavailable'))
 THEN RAISE EXCEPTION 'Native drawing is not eligible for owner recovery'; END IF;
 SELECT submission.boulder_id INTO physical FROM rockdev.protected_photos photo
   JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
   JOIN rockdev.media_blobs blob ON blob.id=photo.blob_id
   WHERE photo.id=document.photo_id AND photo.deleted_at IS NULL AND submission.archived_at IS NULL AND blob.purged_at IS NULL;
 IF physical IS NULL OR EXISTS(SELECT 1 FROM rockdev.boulders WHERE id=physical)
   OR NOT EXISTS(SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND ready AND configured AND refreshed_at>clock_timestamp()-interval '60 seconds')
 THEN RAISE EXCEPTION 'Recovered owner-only media dependency required'; END IF;
 SELECT c.id INTO canonical FROM rockdev.climbing_cache c WHERE (c.id=physical::text OR physical::text=ANY(c.aliases))
   AND c.available AND c.record->>'kind' IN ('BOULDER','LOW_CLIFF') AND c.record->>'stage'<>'ARCHIVED';
 IF canonical IS NULL THEN RAISE EXCEPTION 'Physical owner is unavailable'; END IF;
 IF command.topic='drawpile.topo_contribution.replay' THEN
   SELECT * INTO STRICT contribution FROM rockdev.topo_line_contributions WHERE id=command.aggregate_id FOR UPDATE;
   IF NOT contribution.source_import OR contribution.state<>'REJECTED' OR contribution.rejection_code<>'drawing_unavailable'
     OR contribution.drawpile_layer_id IS NOT NULL OR contribution.applied_at IS NOT NULL
   THEN RAISE EXCEPTION 'Source recording is not eligible for recovery'; END IF;
 END IF;
 INSERT INTO rockdev.native_owner_command_recoveries(operation_id,idempotency_key,transaction_id,canonical_id,
   previous_control,previous_execution,previous_document,previous_contribution)
 VALUES(target_operation,target_key,txid_current(),canonical,to_jsonb(control),to_jsonb(execution),to_jsonb(document),
   CASE WHEN contribution.id IS NOT NULL THEN to_jsonb(contribution) END);
 IF document.state='FAILED' THEN UPDATE rockdev.drawing_documents SET state='PENDING_PROVISION',failure_detail=NULL WHERE id=document.id; END IF;
 IF contribution.id IS NOT NULL THEN UPDATE rockdev.topo_line_contributions SET state='LAYER_PENDING',rejection_code=NULL WHERE id=contribution.id; END IF;
 UPDATE rockdev.drawpile_command_controls SET terminal=false,terminal_at=NULL WHERE idempotency_key=target_key;
 -- Keep the original failure in both immutable journals. The regular worker
 -- retries this implementation failure within its original remaining budget.
 UPDATE rockdev.adapter_command_executions SET last_error='unexpected_failure' WHERE idempotency_key=target_key;
 INSERT INTO rockdev.audit_events(actor_service,action,target_type,target_id,detail)
 VALUES('native-owner-recovery','rockdev.drawpile.owner_dependency_recovered','rockdev.drawing_document',document.id::text,
   jsonb_build_object('operationId',target_operation,'command',target_key,'canonicalId',canonical,'originalFailure','drawing_unavailable'));
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION rockdev.recover_native_owner_command(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rockdev.recover_native_owner_command(uuid,text) TO rockdev_operator;
