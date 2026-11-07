-- A distinct, verified repair may authorize another bounded attempt. Keep every
-- earlier grant and failure immutable; never reset the command's frozen policy.
ALTER TABLE rockdev.native_provision_retry_grants
 DROP CONSTRAINT native_provision_retry_grants_idempotency_key_key,
 ADD CONSTRAINT native_provision_retry_grants_attempt UNIQUE(idempotency_key,maximum_attempt),
 ADD CONSTRAINT native_provision_retry_grants_evidence UNIQUE(idempotency_key,evidence_sha256);

CREATE OR REPLACE FUNCTION rockdev.native_provision_attempt_limit(target_key text, frozen_limit integer) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT coalesce((SELECT max(maximum_attempt) FROM rockdev.native_provision_retry_grants
   WHERE idempotency_key=target_key AND (previous_control->>'max_attempts')::integer=frozen_limit),frozen_limit)
$$;

ALTER TABLE rockdev.drawpile_command_controls DROP CONSTRAINT drawpile_attempt_within_single_grant;
ALTER TABLE rockdev.drawpile_command_controls ADD CONSTRAINT drawpile_attempt_within_recovery_ceiling
 CHECK (current_attempt <= 20);
-- require_native_provision_retry_grant still checks the actual authorized limit
-- on every insert/update. The ceiling alone never authorizes a worker retry.

DO $migration$
DECLARE original text; definition text;
BEGIN
 SELECT pg_get_functiondef('rockdev.grant_native_provision_retry(uuid,text,text,text)'::regprocedure) INTO original;
 definition:=replace(original,'execution.attempts<>control.max_attempts OR control.max_attempts>=20',
   'execution.attempts<>rockdev.native_provision_attempt_limit(target_key,control.max_attempts) OR execution.attempts>=20');
 definition:=replace(definition,
   'EXISTS(SELECT 1 FROM rockdev.native_provision_retry_grants WHERE idempotency_key=target_key)',
   'EXISTS(SELECT 1 FROM rockdev.native_provision_retry_grants WHERE idempotency_key=target_key AND evidence_sha256=target_evidence_sha256)');
 IF definition=original OR position('execution.attempts<>control.max_attempts' IN definition)>0
   OR position('AND evidence_sha256=target_evidence_sha256' IN definition)=0
 THEN RAISE EXCEPTION 'Native provisioning recovery guard not found'; END IF;
 EXECUTE definition;

 -- An operator grant follows a verified repair. Its one authorized attempt is
 -- immediately eligible; ordinary retries keep their original backoff. The
 -- grant no longer matches once the claim increments the attempt counter.
 SELECT pg_get_functiondef('rockdev.claim_next_drawpile_command(text,integer,integer,integer,integer)'::regprocedure) INTO original;
 definition:=replace(original,
   'AND execution.last_attempted_at <= now_at - make_interval(',
   'AND (EXISTS (SELECT 1 FROM rockdev.native_provision_retry_grants recovery WHERE recovery.idempotency_key=execution.idempotency_key AND recovery.maximum_attempt=execution.attempts+1) OR execution.last_attempted_at <= now_at - make_interval(');
 definition:=replace(definition,')::integer'||chr(10)||'        )',')::integer'||chr(10)||'        ))');
 IF definition=original OR position('recovery.maximum_attempt=execution.attempts+1' IN definition)=0
 THEN RAISE EXCEPTION 'Native provisioning backoff guard not found'; END IF;
 EXECUTE definition;
END $migration$;
