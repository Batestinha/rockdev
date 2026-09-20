CREATE OR REPLACE FUNCTION rockdev.discovery_scan_preflight() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
DECLARE current_key text;mask jsonb;
BEGIN
  IF NEW.kind<>'SCAN' OR NEW.state NOT IN ('QUEUED','RUNNING') THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND OLD.state='RUNNING' AND OLD.lease_until>clock_timestamp() THEN RETURN NEW;END IF;
  mask:=coalesce(NEW.payload->'terrain',NEW.payload->'imagery')->'scanPolicyMask';
  -- Compatible older unmasked jobs keep their frozen empty mask. The scanning
  -- claim guard qualifies them against the applied revision before leasing.
  IF mask IS NULL AND NEW.territory='MAINLAND' AND EXISTS(SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL) THEN RETURN NEW;END IF;
  current_key:=coalesce(mask->>'sha256',rockdev.discovery_scan_gate_key());
  IF NEW.scan_gate IS NULL OR NEW.scan_gate_key IS DISTINCT FROM current_key THEN
    NEW.scan_gate:=rockdev.discovery_scan_gate(NEW.payload,NEW.territory);NEW.scan_gate_key:=current_key;
  END IF;
  IF NEW.scan_gate->>'decision'='SKIP' THEN
    NEW.state:='SKIPPED';NEW.failure_code:=NEW.scan_gate->>'reason';NEW.finished_at:=clock_timestamp();
    NEW.lease_id:=NULL;NEW.lease_until:=NULL;
    IF TG_OP='UPDATE' THEN NEW.attempts:=OLD.attempts;END IF;
  ELSIF TG_OP='UPDATE' AND OLD.state='SKIPPED' THEN NEW.failure_code:=NULL;NEW.finished_at:=NULL;NEW.retry_after:='epoch';END IF;
  RETURN NEW;
END $fn$;
