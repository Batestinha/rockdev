-- Grant one extra attempt after an independently verified protected-media
-- outage repair. A CLIFF may use this path only on its exact active owner ID.
-- Preserve the operator-only grant, frozen attempts and terminal history.
DO $migration$
DECLARE original text; definition text;
BEGIN
  SELECT pg_get_functiondef('rockdev.grant_native_provision_retry(uuid,text,text,text)'::regprocedure)
    INTO original;
  IF position('execution.last_error<>''agent_unavailable''' IN original)=0
     OR position('document.failure_detail<>''agent_unavailable''' IN original)=0
     OR position('c.record->>''kind'' IN (''BOULDER'',''LOW_CLIFF'')' IN original)=0
  THEN RAISE EXCEPTION 'Native provisioning recovery guard not found'; END IF;

  definition:=replace(original,'execution.last_error<>''agent_unavailable''',
    'coalesce(execution.last_error,'''') NOT IN (''agent_unavailable'',''media_gateway_unavailable'')
     OR (execution.last_error=''media_gateway_unavailable'' AND
       (command.settlement IS DISTINCT FROM ''FAILED_TERMINAL''
        OR command.settlement_reason IS DISTINCT FROM execution.last_error))');
  definition:=replace(definition,'document.failure_detail<>''agent_unavailable''',
    'document.failure_detail IS DISTINCT FROM execution.last_error');
  definition:=replace(definition,'c.record->>''kind'' IN (''BOULDER'',''LOW_CLIFF'')',
    '(c.record->>''kind'' IN (''BOULDER'',''LOW_CLIFF'')
      OR (execution.last_error=''media_gateway_unavailable''
          AND c.id=physical::text AND c.record->>''kind''=''CLIFF''))');
  EXECUTE definition;
END $migration$;
