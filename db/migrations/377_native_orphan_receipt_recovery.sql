-- A native command can succeed before the owner lookup in SQL completion fails.
-- Preserve that result in the recovery journal and replay the same command key;
-- the native agent returns its retained receipt instead of creating another item.
DO $migration$
DECLARE original text; definition text;
BEGIN
 SELECT pg_get_functiondef('rockdev.recover_native_owner_command(uuid,text)'::regprocedure) INTO original;
 definition:=replace(original,'OR execution.result_payload IS NOT NULL OR execution.completed_at IS NOT NULL',
   'OR execution.completed_at IS NOT NULL');
 IF definition=original THEN RAISE EXCEPTION 'Native recovery result guard not found'; END IF;
 definition:=replace(definition,'SELECT * INTO STRICT document FROM rockdev.drawing_documents',
   'IF execution.result_payload IS NOT NULL AND NOT EXISTS (
     SELECT 1 FROM rockdev.drawpile_command_events event
     WHERE event.idempotency_key=execution.idempotency_key
       AND event.claim_token=control.current_claim_token
       AND event.attempt=execution.attempts
       AND event.worker_instance_id=control.current_worker_instance_id
       AND event.kind=''ORPHANED'' AND event.failure_code=''drawing_unavailable'' AND event.terminal
       AND event.result_payload_sha256=encode(public.digest(convert_to(execution.result_payload::text,''UTF8''),''sha256''),''hex'')
   ) THEN RAISE EXCEPTION ''Native result lacks the matching owner-failure receipt''; END IF;
   SELECT * INTO STRICT document FROM rockdev.drawing_documents');
 definition:=replace(definition,'OR contribution.drawpile_layer_id IS NOT NULL OR contribution.applied_at IS NOT NULL',
   'OR (contribution.drawpile_layer_id IS NOT NULL AND (execution.result_payload IS NULL
      OR execution.result_payload->>''drawpileLayerId'' IS DISTINCT FROM contribution.drawpile_layer_id::text))
    OR contribution.applied_at IS NOT NULL');
 definition:=replace(definition,$before$SET state='LAYER_PENDING',rejection_code=NULL WHERE id=contribution.id$before$,
   $after$SET state='LAYER_PENDING',rejection_code=NULL,drawpile_layer_id=NULL WHERE id=contribution.id$after$);
 EXECUTE definition;

 -- The original native layer remains in the immutable previous contribution
 -- and command receipt. Only this journalled recovery may clear its live slot
 -- so normal completion can bind the same idempotent native result again.
 SELECT pg_get_functiondef('rockdev.protect_topo_line_contribution()'::regprocedure) INTO original;
 definition:=replace(original,$before$OLD.state='REJECTED' AND NEW.state='LAYER_PENDING' AND NEW.rejection_code IS NULL$before$,
   $after$OLD.state='REJECTED' AND NEW.state='LAYER_PENDING' AND NEW.rejection_code IS NULL AND NEW.drawpile_layer_id IS NULL$after$);
 definition:=replace(definition,$before$ARRAY['state','rejection_code']$before$,$after$ARRAY['state','rejection_code','drawpile_layer_id']$after$);
 IF definition=original THEN RAISE EXCEPTION 'Native contribution recovery guard not found'; END IF;
 EXECUTE definition;
END $migration$;
