-- Operational source packaging and fresh-request generations are not scientific
-- scan identity. Explicit maintenance and independent human-find causes remain.
CREATE FUNCTION rockdev.discovery_raw_scan_identity(payload jsonb) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT CASE WHEN $1#>>'{configuration,engine}'='POINT_CLOUD_V1' THEN encode(digest(jsonb_build_object(
  'contract','topomare.rockdev.native-scan-identity.v1',
  'crs',$1#>'{terrain,source,nativeCrs}','cell',$1#>'{terrain,cell}',
  'raw',(SELECT jsonb_agg(sha ORDER BY sha) FROM(SELECT DISTINCT a->>'sha256' sha FROM jsonb_array_elements($1#>'{terrain,source,assets}')a)t),
  'mask',$1#>'{terrain,scanPolicyMask,sha256}',
  'configuration',($1->'configuration')-'resultGeneration'-'preserveScenes',
  'maintenance',CASE WHEN EXISTS(SELECT 1 FROM rockdev.scanning_manual_batches b
    JOIN rockdev.scanning_selection_batches link ON link.batch_id=b.id
    JOIN rockdev.scanning_selections s ON s.id=link.selection_id
    WHERE b.inputs#>>'{configuration,resultGeneration}'=$1#>>'{configuration,resultGeneration}'
      AND s.kind='FRESH') THEN NULL ELSE $1#>'{configuration,resultGeneration}' END
 )::text,'sha256'),'hex') END
$$;
CREATE TABLE rockdev.discovery_canonical_scans(
 identity text NOT NULL CHECK(identity~'^[a-f0-9]{64}$'),job_id uuid NOT NULL REFERENCES rockdev.discovery_jobs(id),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(identity,job_id));
CREATE TABLE rockdev.discovery_scan_source_aliases(
 manifest_sha256 text NOT NULL REFERENCES rockdev.discovery_sources(manifest_sha256),
 cell_x integer NOT NULL,cell_y integer NOT NULL,job_id uuid NOT NULL REFERENCES rockdev.discovery_jobs(id),
 identity text NOT NULL,
 FOREIGN KEY(identity,job_id) REFERENCES rockdev.discovery_canonical_scans(identity,job_id),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(manifest_sha256,cell_x,cell_y,job_id));
INSERT INTO rockdev.discovery_canonical_scans(identity,job_id)
 SELECT DISTINCT ON(identity) identity,id FROM(
  SELECT rockdev.discovery_raw_scan_identity(payload) identity,id,state,queued_at FROM rockdev.discovery_jobs
  WHERE kind='SCAN' AND state IN('QUEUED','RUNNING','COMPLETED','NO_DATA') AND payload#>>'{configuration,engine}'='POINT_CLOUD_V1'
 )j WHERE identity IS NOT NULL ORDER BY identity,(state IN('COMPLETED','NO_DATA')) DESC,(state='RUNNING') DESC,queued_at,id;
ALTER FUNCTION rockdev.scanning_source_selected(text,jsonb) RENAME TO scanning_source_selected_v301;
CREATE FUNCTION rockdev.scanning_source_selected(sha text,inputs jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT rockdev.scanning_source_selected_v301(sha,inputs) OR EXISTS(
  SELECT 1 FROM rockdev.discovery_incremental_sources s WHERE s.manifest_sha256=sha AND s.plan_id=(inputs->>'acquisitionPlanId')::uuid) OR EXISTS(
  SELECT 1 FROM rockdev.discovery_scan_source_aliases a JOIN rockdev.discovery_incremental_sources s ON s.manifest_sha256=a.manifest_sha256
  JOIN rockdev.discovery_jobs j ON j.id=a.job_id WHERE j.payload#>>'{terrain,sourceManifestSha256}'=sha
    AND s.plan_id=(inputs->>'acquisitionPlanId')::uuid)
$$;
ALTER FUNCTION rockdev.scanning_cell_resolution(integer,integer,jsonb,jsonb,uuid) RENAME TO scanning_cell_resolution_v301;
CREATE FUNCTION rockdev.scanning_cell_resolution(x integer,y integer,inputs jsonb,mask jsonb,execution uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
DECLARE legacy jsonb;binding rockdev.discovery_incremental_sources;job rockdev.discovery_jobs;state text;reason text;
BEGIN
 legacy:=rockdev.scanning_cell_resolution_v301(x,y,inputs,mask,execution);
 IF legacy->>'state'='SKIPPED' OR legacy->>'reason' IN('FROZEN_MAINLAND_BOUNDARY_MISSING','OUTSIDE_FROZEN_MAINLAND_BOUNDARY') THEN RETURN legacy;END IF;
 SELECT s.* INTO binding FROM rockdev.discovery_incremental_sources s
  WHERE s.plan_id=(inputs->>'acquisitionPlanId')::uuid AND s.cell_x=x AND s.cell_y=y
  ORDER BY s.recorded_at DESC,s.manifest_sha256 LIMIT 1;
 IF binding.manifest_sha256 IS NULL THEN
  -- Complete current native evidence owns the cell even if an unrelated area
  -- registration is still pending. Never infer completion from candidate count.
  IF legacy->>'reason'='SOURCE_REGISTRATION_PENDING' AND EXISTS(
   SELECT 1 FROM rockdev.discovery_scan_footprints f JOIN rockdev.discovery_jobs j ON j.id=f.job_id
   JOIN rockdev.discovery_scan_metrics m ON m.scan_job_id=j.id
   JOIN rockdev.discovery_receipts r ON r.job_id=j.id AND r.completed
   WHERE j.state='COMPLETED' AND m.cell_x=x AND m.cell_y=y AND m.measurement_kind='POINTS'
     AND (m.evidence->>'windowsCompleted')::int=64 AND (m.evidence->>'windowsTotal')::int=64
     AND rockdev.scanning_source_selected(f.source_manifest_sha256,inputs)
     AND rockdev.scanning_payload_compatible(j.payload,inputs,mask)
  ) THEN RETURN jsonb_build_object('state','SCANNED','reason',NULL,'requiredScans',1,'published',1,'maskSha256',mask->>'sha256');END IF;
  -- A queued/running native job can be ready even while another acquisition
  -- association is pending; do not describe that job as being registered.
  IF legacy->>'reason'='SOURCE_REGISTRATION_PENDING' AND EXISTS(
   SELECT 1 FROM rockdev.discovery_scan_footprints f JOIN rockdev.discovery_jobs j ON j.id=f.job_id
   WHERE floor((j.payload#>>'{terrain,cell,bounds,0}')::float/512)::int=x AND floor((j.payload#>>'{terrain,cell,bounds,1}')::float/512)::int=y AND j.state IN('QUEUED','RUNNING') AND rockdev.scanning_source_selected(f.source_manifest_sha256,inputs) AND rockdev.scanning_payload_compatible(j.payload,inputs,mask)
  ) THEN RETURN jsonb_set(legacy,'{reason}','"SCAN_QUEUED"');END IF;
  RETURN legacy;
 END IF;
 SELECT j.* INTO job FROM rockdev.discovery_scan_source_aliases a JOIN rockdev.discovery_jobs j ON j.id=a.job_id
  WHERE a.manifest_sha256=binding.manifest_sha256 AND a.cell_x=x AND a.cell_y=y
    AND rockdev.scanning_payload_compatible(j.payload,inputs,mask) AND j.state<>'CANCELLED'
  ORDER BY (j.state='COMPLETED') DESC,j.queued_at DESC,j.id LIMIT 1;
 IF job.id IS NULL THEN state:='PENDING';reason:='REQUIRED_SCAN_PENDING';
 ELSIF job.state='COMPLETED' AND EXISTS(SELECT 1 FROM rockdev.discovery_receipts WHERE job_id=job.id AND completed) THEN state:='SCANNED';
 ELSIF job.state='NO_DATA' AND EXISTS(SELECT 1 FROM rockdev.discovery_receipts WHERE job_id=job.id AND completed) THEN state:='UNAVAILABLE';reason:='NO_USABLE_DATA';
 ELSIF job.failure_code IS NOT NULL THEN state:='BLOCKED';reason:=job.failure_code;
 ELSE state:='PENDING';reason:=CASE WHEN job.state='RUNNING' THEN 'SCAN_RUNNING' ELSE 'SCAN_QUEUED' END;END IF;
 RETURN jsonb_build_object('state',state,'reason',reason,'requiredScans',1,'published',CASE WHEN state='SCANNED' THEN 1 ELSE 0 END,
  'maskSha256',mask->>'sha256','sourceSetSha256',binding.proof_sha256);
END $$;
DO $$ DECLARE name text; BEGIN
 FOREACH name IN ARRAY ARRAY['discovery_canonical_scans','discovery_scan_source_aliases'] LOOP
  EXECUTE format('CREATE TRIGGER immutable_record BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record()',name);
  EXECUTE format('CREATE TRIGGER no_truncate BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record()',name);
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN EXECUTE format('GRANT SELECT,INSERT ON rockdev.%I TO rockdev_api',name);END IF;
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION rockdev.discovery_raw_scan_identity(jsonb),rockdev.scanning_source_selected(text,jsonb),rockdev.scanning_cell_resolution(integer,integer,jsonb,jsonb,uuid) FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
 GRANT EXECUTE ON FUNCTION rockdev.discovery_raw_scan_identity(jsonb),rockdev.scanning_source_selected(text,jsonb),rockdev.scanning_cell_resolution(integer,integer,jsonb,jsonb,uuid) TO rockdev_api;
END IF;END $$;
