-- Operational status belongs to the leased job. Immutable receipts and source
-- evidence are unchanged. A new claim clears the previous worker's activity.
ALTER TABLE rockdev.discovery_jobs
  ADD COLUMN runtime_progress jsonb,
  ADD COLUMN progress_at timestamptz,
  ADD CONSTRAINT discovery_runtime_progress_object CHECK(runtime_progress IS NULL OR jsonb_typeof(runtime_progress)='object');

-- Preserve readers of the invoker view when it delegates to the shared policy.
DO $$ DECLARE reader text; BEGIN
  FOREACH reader IN ARRAY ARRAY['rockdev_map_pack_worker','rockdev_operator'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=reader) AND
      has_table_privilege(reader,'rockdev.discovery_effective_candidates','SELECT') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION rockdev.discovery_effective_candidate_read(uuid[]) TO %I',reader);
    END IF;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION rockdev.discovery_job_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP<>'UPDATE' THEN RAISE EXCEPTION 'discovery work cannot be removed'; END IF;
  IF (to_jsonb(NEW)-ARRAY['state','lease_id','lease_until','checkpoint','attempts','retry_after','failure_code','completed_at','finished_at','scan_gate','scan_gate_key','runtime_progress','progress_at'])
    IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['state','lease_id','lease_until','checkpoint','attempts','retry_after','failure_code','completed_at','finished_at','scan_gate','scan_gate_key','runtime_progress','progress_at'])
    OR (OLD.state IN ('COMPLETED','CANCELLED','NO_DATA') AND NEW IS DISTINCT FROM OLD) THEN
    RAISE EXCEPTION 'discovery job identity and completed work are immutable';
  END IF;
  RETURN NEW;
END $$;
