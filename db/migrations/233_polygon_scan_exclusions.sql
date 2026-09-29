-- Every runnable scan uses a frozen polygon policy. Old work and receipts stay
-- immutable; pending unmasked work receives a new, independently hashed job.
CREATE TABLE rockdev.discovery_polygon_replacement_requests(
 job_id uuid PRIMARY KEY REFERENCES rockdev.discovery_jobs(id),
 requested_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.discovery_polygon_replacements(
 job_id uuid PRIMARY KEY REFERENCES rockdev.discovery_polygon_replacement_requests(job_id),
 replacement_job_id uuid NOT NULL REFERENCES rockdev.discovery_jobs(id),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO rockdev.discovery_polygon_replacement_requests(job_id)
 SELECT j.id FROM rockdev.discovery_jobs j WHERE j.kind='SCAN' AND j.payload ? 'terrain'
 AND NOT (j.payload->'terrain' ? 'scanPolicyMask') AND j.state IN ('QUEUED','RUNNING','SKIPPED');

CREATE OR REPLACE FUNCTION rockdev.discovery_scan_gate(payload jsonb,territory text) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $fn$
DECLARE preparation jsonb;found boolean:=false;all_excluded boolean:=true;hashes jsonb:='[]';
BEGIN
 FOR preparation IN SELECT value FROM jsonb_each(payload) WHERE key IN ('terrain','imagery') LOOP
  IF preparation->'scanPolicyMask' IS NULL OR preparation->'scanPolicyMask'='null'::jsonb THEN
   RETURN jsonb_build_object('policy','partial-exclusion-v1','decision','REPLACE','reason','POLYGON_MASK_REQUIRED');
  END IF;
  found:=true;all_excluded:=all_excluded AND coalesce((preparation->'scanPolicyMask'->>'fullyExcluded')::boolean,false);
  hashes:=hashes||jsonb_build_array(preparation->'scanPolicyMask'->>'sha256');
 END LOOP;
 RETURN jsonb_build_object('policy','partial-exclusion-v1',
  'decision',CASE WHEN found AND all_excluded THEN 'SKIP' ELSE 'ALLOW' END,
  'reason',CASE WHEN found AND all_excluded THEN 'POLICY_EXCLUDED_CORE' ELSE 'ELIGIBLE_REMAINDER' END,'maskSha256s',hashes);
END $fn$;
CREATE OR REPLACE FUNCTION rockdev.discovery_scan_preflight() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
DECLARE current_key text;mask jsonb;
BEGIN
 IF NEW.kind<>'SCAN' OR NEW.state NOT IN ('QUEUED','RUNNING') THEN RETURN NEW;END IF;
 mask:=coalesce(NEW.payload->'terrain',NEW.payload->'imagery')->'scanPolicyMask';
 IF mask IS NULL OR mask='null'::jsonb THEN
  NEW.state:='CANCELLED';NEW.failure_code:='POLYGON_MASK_REQUIRED';NEW.finished_at:=clock_timestamp();
  NEW.lease_id:=NULL;NEW.lease_until:=NULL;NEW.runtime_progress:=NULL;
  NEW.scan_gate:=rockdev.discovery_scan_gate(NEW.payload,NEW.territory);NEW.scan_gate_key:='polygon-required-v1';
  RETURN NEW;
 END IF;
 IF TG_OP='UPDATE' AND OLD.state='RUNNING' AND OLD.lease_until>clock_timestamp() THEN RETURN NEW;END IF;
 current_key:=mask->>'sha256';
 IF NEW.scan_gate IS NULL OR NEW.scan_gate_key IS DISTINCT FROM current_key THEN
  NEW.scan_gate:=rockdev.discovery_scan_gate(NEW.payload,NEW.territory);NEW.scan_gate_key:=current_key;
 END IF;
 IF NEW.scan_gate->>'decision'='SKIP' THEN
  NEW.state:='SKIPPED';NEW.failure_code:=NEW.scan_gate->>'reason';NEW.finished_at:=clock_timestamp();
  NEW.lease_id:=NULL;NEW.lease_until:=NULL;
  IF TG_OP='UPDATE' THEN NEW.attempts:=OLD.attempts;END IF;
 END IF;
 RETURN NEW;
END $fn$;
UPDATE rockdev.discovery_jobs SET state='CANCELLED',failure_code='POLYGON_MASK_REQUIRED',finished_at=clock_timestamp(),
 lease_id=NULL,lease_until=NULL,runtime_progress=NULL
 WHERE id IN (SELECT job_id FROM rockdev.discovery_polygon_replacement_requests);
DROP FUNCTION rockdev.discovery_legacy_scan_gate(jsonb,text);
DROP FUNCTION rockdev.discovery_geology_scan_gate(jsonb,text);

-- Compatibility manual-cell reads now describe verified analysis. Rendering a
-- human raster is no longer a prerequisite for completion or usable coverage.
CREATE OR REPLACE FUNCTION rockdev.discovery_cell_status(x integer,y integer,request uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 WITH scans AS MATERIALIZED(
  SELECT j.* FROM rockdev.discovery_cell_work(x,y,request) j
  WHERE NOT EXISTS(SELECT 1 FROM rockdev.discovery_polygon_replacement_requests r WHERE r.job_id=j.id)
 ),facts AS(SELECT
  (SELECT count(*) FROM scans) total,
  (SELECT count(*) FROM scans s WHERE s.state IN ('COMPLETED','NO_DATA') AND EXISTS(
    SELECT 1 FROM rockdev.discovery_receipts r WHERE r.job_id=s.id AND r.completed)) analyzed,
  EXISTS(SELECT 1 FROM scans s JOIN rockdev.discovery_scan_metrics m ON m.scan_job_id=s.id WHERE m.valid_core_pixels>0)
   OR EXISTS(SELECT 1 FROM scans s JOIN rockdev.discovery_map_publications p ON p.scan_job_id=s.id WHERE p.valid_core_pixels>0) usable,
  (SELECT count(*) FROM scans WHERE state='SKIPPED') skipped,
  EXISTS(SELECT 1 FROM scans WHERE state='RUNNING' AND lease_until>clock_timestamp()) scanning,
  EXISTS(SELECT 1 FROM scans WHERE state IN ('QUEUED','RUNNING')) pending,
  EXISTS(SELECT 1 FROM scans s WHERE s.state IN ('COMPLETED','NO_DATA') AND NOT EXISTS(
    SELECT 1 FROM rockdev.discovery_receipts r WHERE r.job_id=s.id AND r.completed)) missing_receipt,
  (SELECT min(failure_code) FROM scans WHERE state='SKIPPED') skip_reason,
  (SELECT min(retry_after) FROM scans WHERE state IN ('QUEUED','RUNNING') AND failure_code IS NOT NULL) retry_at,
  (SELECT failure_code FROM scans WHERE state IN ('QUEUED','RUNNING') AND failure_code IS NOT NULL ORDER BY retry_after LIMIT 1) failure,
  EXISTS(SELECT 1 FROM rockdev.national_acquisition_cells a WHERE x*512<(a.cell_x+1)*8000 AND (x+1)*512>a.cell_x*8000
   AND y*512<(a.cell_y+1)*8000 AND (y+1)*512>a.cell_y*8000 AND a.state='FAILED') failed,
  EXISTS(SELECT 1 FROM rockdev.national_acquisition_cells a WHERE x*512<(a.cell_x+1)*8000 AND (x+1)*512>a.cell_x*8000
   AND y*512<(a.cell_y+1)*8000 AND (y+1)*512>a.cell_y*8000 AND a.state<>'EMPTY'
   AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_source_acquisitions s WHERE s.cell_id=a.id)) waiting
 ),status AS(SELECT *,CASE WHEN scanning THEN 'RUNNING' WHEN pending THEN 'QUEUED'
  WHEN failed OR missing_receipt THEN 'NEEDS_ATTENTION' WHEN waiting THEN 'WAITING_DATA'
  WHEN analyzed>0 AND usable THEN 'READY' WHEN analyzed>0 THEN 'NO_DATA'
  WHEN skipped>0 AND skipped=total THEN 'SKIPPED' ELSE 'NO_DATA' END state FROM facts)
 SELECT jsonb_build_object('state',state,'reason',coalesce(failure,CASE
  WHEN failed THEN 'SOURCE_ACQUISITION_FAILED' WHEN missing_receipt THEN 'SCAN_RECEIPT_UNAVAILABLE'
  WHEN state='SKIPPED' THEN skip_reason WHEN state='NO_DATA' THEN 'NO_VALID_SOURCE_PIXELS' END),
  'retryAt',retry_at,'published',analyzed,'publicationTotal',analyzed) FROM status
$$;

-- A new epoch reassesses completed machine results using the same qualified
-- polygons. Effective reads use the resulting append-only context assessments.
INSERT INTO rockdev.discovery_context_epochs(source_kind,detail)
 VALUES('BOOTSTRAP','{"policy":"partial-exclusion-v1","reason":"Reassess completed candidates under polygon scan exclusions"}');
DO $$ DECLARE t text;BEGIN
 FOREACH t IN ARRAY ARRAY['discovery_polygon_replacement_requests','discovery_polygon_replacements'] LOOP
  EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record()',t||'_immutable',t);
  EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record()',t||'_no_truncate',t);
  EXECUTE format('REVOKE ALL ON rockdev.%I FROM PUBLIC',t);
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN EXECUTE format('GRANT SELECT,INSERT ON rockdev.%I TO rockdev_api',t);END IF;
 END LOOP;
END $$;
