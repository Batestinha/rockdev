-- Retire image discovery without rewriting immutable plans, evidence, sources,
-- annotations, receipts or completed outputs. Effective scan requirements are LiDAR.
CREATE FUNCTION rockdev.discovery_scanner_job_active(j rockdev.discovery_jobs) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT coalesce(CASE j.kind
 WHEN 'SCAN' THEN j.payload ? 'terrain' AND NOT (j.payload ? 'imagery') AND NOT (coalesce(j.payload->'models','{}') ? 'visual')
 WHEN 'TRAIN' THEN j.payload->'snapshot'->>'modality'='LIDAR'
 WHEN 'EVALUATE' THEN j.payload->'snapshot'->>'modality'='LIDAR'
 WHEN 'PUBLISH_MAP_LAYERS' THEN j.payload->>'modality'='LIDAR'
 WHEN 'REGISTER_SOURCE' THEN EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(j.payload->'receipt'->'objects','[]')) o
   WHERE o->>'gdalProfile'='DGT_MDT_50CM_GEOTIFF_V1')
 ELSE true END,false)
$$;

CREATE TABLE rockdev.discovery_scanner_retirements (
 modality text PRIMARY KEY CHECK(modality='VISUAL'),retired_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 reason text NOT NULL,retained_jobs jsonb NOT NULL
);
INSERT INTO rockdev.discovery_scanner_retirements(modality,reason,retained_jobs)
 SELECT 'VISUAL','User requested LiDAR-only discovery',coalesce(jsonb_object_agg(kind,n),'{}')
 FROM (SELECT kind,count(*) n FROM rockdev.discovery_jobs j WHERE NOT rockdev.discovery_scanner_job_active(j) GROUP BY kind) counts;
CREATE TRIGGER discovery_scanner_retirements_immutable BEFORE UPDATE OR DELETE ON rockdev.discovery_scanner_retirements
 FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER discovery_scanner_retirements_no_truncate BEFORE TRUNCATE ON rockdev.discovery_scanner_retirements
 FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();

CREATE FUNCTION rockdev.discovery_lidar_only_admission() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.state IN ('QUEUED','RUNNING') AND NOT rockdev.discovery_scanner_job_active(NEW) THEN
   NEW.state:='CANCELLED';NEW.failure_code:='IMAGE_SCANNER_RETIRED';
   NEW.lease_id:=NULL;NEW.lease_until:=NULL;NEW.runtime_progress:=NULL;NEW.finished_at:=clock_timestamp();
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER discovery_lidar_only_admission BEFORE INSERT OR UPDATE ON rockdev.discovery_jobs
 FOR EACH ROW EXECUTE FUNCTION rockdev.discovery_lidar_only_admission();
UPDATE rockdev.discovery_jobs j SET state='CANCELLED',failure_code='IMAGE_SCANNER_RETIRED',
 lease_id=NULL,lease_until=NULL,runtime_progress=NULL,finished_at=clock_timestamp()
 WHERE j.state IN ('QUEUED','RUNNING') AND NOT rockdev.discovery_scanner_job_active(j);
UPDATE rockdev.discovery_learning_control SET paused=true,updated_at=clock_timestamp() WHERE modality='VISUAL';
-- Unconfirmed mixed previews are replaced by new immutable LiDAR-only requests.
UPDATE rockdev.national_acquisition_cells c SET state='QUEUED',preview_id=NULL,updated_at=clock_timestamp()
 WHERE c.state='PREVIEW';
UPDATE rockdev.national_acquisition_cells c SET state='EMPTY',failure_code=NULL,updated_at=clock_timestamp()
 WHERE c.state='REGISTER' AND EXISTS(SELECT 1 FROM rockdev.dgt_acquisition_receipts r WHERE r.job_id=c.acquisition_job_id)
 AND NOT EXISTS(SELECT 1 FROM rockdev.dgt_acquisition_receipts r CROSS JOIN LATERAL jsonb_array_elements(r.receipt->'objects') o
   WHERE r.job_id=c.acquisition_job_id AND o->>'gdalProfile'='DGT_MDT_50CM_GEOTIFF_V1');

ALTER FUNCTION rockdev.scanning_job_allowed(rockdev.discovery_jobs) RENAME TO scanning_job_allowed_v228;
CREATE FUNCTION rockdev.scanning_job_allowed(j rockdev.discovery_jobs) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
BEGIN
 IF NOT rockdev.discovery_scanner_job_active(j) THEN RETURN false;END IF;
 RETURN rockdev.scanning_job_allowed_v228(j);
END $$;

CREATE OR REPLACE FUNCTION rockdev.scanning_payload_compatible(payload jsonb,inputs jsonb,mask jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT coalesce(payload ? 'terrain' AND NOT (payload ? 'imagery')
  AND coalesce(payload->'terrain'->'scanPolicyMask'->'geometry',payload->'terrain'->'settlementMask','null'::jsonb)=coalesce(mask->'geometry','null'::jsonb)
  AND coalesce(payload->'models','{}')=coalesce(inputs->'models'->'LIDAR','{}')
  AND coalesce(payload->'configuration','{}') @> (coalesce(inputs->'configuration','{}')
    - ARRAY['visualWindowPixels','visualWindowOverlapPixels','visualScoreThreshold','bootstrapPolicy','objectExtentPolicy']),false)
$$;

CREATE OR REPLACE FUNCTION rockdev.scanning_scan_selected(payload jsonb) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE
 preparation jsonb:=payload->'terrain';
 selected_x integer:=floor((preparation->'cell'->'bounds'->>0)::float/512)::integer;
 selected_y integer:=floor((preparation->'cell'->'bounds'->>1)::float/512)::integer;
 
 candidate record;
BEGIN
 IF NOT (payload ? 'terrain') OR payload ? 'imagery' OR payload->'models' ? 'visual' THEN RETURN false;END IF;
 FOR candidate IN
   SELECT b.inputs,m.mask FROM rockdev.scanning_manual_cells m
   JOIN rockdev.scanning_manual_batches b ON b.id=m.request_id
   WHERE m.cell_x=selected_x AND m.cell_y=selected_y AND m.state IN ('PENDING','BLOCKED')
     AND NOT (m.mask->>'fullyExcluded')::boolean
 LOOP
   IF rockdev.scanning_source_selected(preparation->>'sourceManifestSha256',candidate.inputs)
     AND rockdev.scanning_payload_compatible(payload,candidate.inputs,candidate.mask) THEN RETURN true;END IF;
 END LOOP;
 SELECT r.inputs,p.mask INTO candidate FROM rockdev.scanning_control c
 JOIN rockdev.scanning_plan_revisions r ON r.revision=c.revision
 JOIN rockdev.scanning_plan_cells p ON p.revision=c.revision
 JOIN rockdev.scanning_cell_progress cp ON cp.execution_id=c.execution_id AND cp.cell_x=p.cell_x AND cp.cell_y=p.cell_y
 JOIN rockdev.scanning_stage_progress s ON s.execution_id=c.execution_id AND s.stage_id=p.stage_id
 WHERE p.cell_x=selected_x AND p.cell_y=selected_y AND cp.state IN ('PENDING','BLOCKED') AND s.state='ACTIVE'
   AND NOT c.paused AND rockdev.discovery_automatic_scanning() AND NOT (p.mask->>'fullyExcluded')::boolean;
 IF NOT FOUND THEN RETURN false;END IF;
 RETURN coalesce(rockdev.scanning_source_selected(preparation->>'sourceManifestSha256',candidate.inputs)
   AND rockdev.scanning_payload_compatible(payload,candidate.inputs,candidate.mask),false);
END $$;

CREATE OR REPLACE FUNCTION rockdev.scanning_cell_resolution(x integer,y integer,inputs jsonb,mask jsonb,execution uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $fn$
DECLARE core public.geometry;eligible public.geometry;mask_geometry public.geometry;acquisition_count integer;acquisition_waiting boolean;acquisition_failed boolean;
  required text;source record;job rockdev.discovery_jobs;source_count integer;any_scanned boolean:=false;any_pending boolean:=false;
  any_blocked boolean:=false;reason text;publication_count integer:=0;required_count integer:=0;publications integer;skip_reason text;
BEGIN
  SELECT a.reason INTO skip_reason FROM rockdev.scanning_administrative_skips a
    WHERE a.execution_id=execution AND a.cell_x=x AND a.cell_y=y LIMIT 1;
  IF skip_reason IS NOT NULL THEN RETURN jsonb_build_object('state','SKIPPED','reason',skip_reason,'administrative',true);END IF;
  IF (mask->>'fullyExcluded')::boolean THEN RETURN jsonb_build_object('state','SKIPPED','reason','POLICY_EXCLUDED_CORE','maskSha256',mask->>'sha256');END IF;
  core:=ST_Transform(ST_MakeEnvelope(x*512,y*512,(x+1)*512,(y+1)*512,3763),4326);
  eligible:=core;
  IF mask ? 'geometry' THEN
    mask_geometry:=ST_SetSRID(ST_GeomFromGeoJSON(mask->'geometry'),4326);
    -- GeoJSON serialization can make a previously valid exclusion polygon
    -- self intersect. Repair that polygon before GEOS subtracts it from the core.
    IF NOT ST_IsValid(mask_geometry,0) THEN
      mask_geometry:=ST_CollectionExtract(ST_MakeValid(mask_geometry),3);
    END IF;
    eligible:=ST_Difference(core,mask_geometry);
  END IF;
  SELECT count(*),coalesce(bool_or(a.state NOT IN ('EMPTY','COMPLETED')),true),coalesce(bool_or(a.state='FAILED'),false)
    INTO acquisition_count,acquisition_waiting,acquisition_failed FROM rockdev.national_acquisition_cells a
    WHERE a.plan_id=(inputs->>'acquisitionPlanId')::uuid
      AND a.cell_x BETWEEN floor(x*512.0/8000)::int AND ceil((x+1)*512.0/8000)::int-1
      AND a.cell_y BETWEEN floor(y*512.0/8000)::int AND ceil((y+1)*512.0/8000)::int-1;
  IF acquisition_count=0 OR acquisition_waiting THEN any_pending:=true;reason:='SOURCE_REGISTRATION_PENDING';END IF;
  IF acquisition_failed THEN any_blocked:=true;reason:='SOURCE_ACQUISITION_FAILED';END IF;
  FOR required IN SELECT 'LIDAR'::text LOOP
    source_count:=0;
    FOR source IN SELECT s.* FROM rockdev.discovery_sources s
      WHERE s.territory='MAINLAND' AND s.modality=required AND ST_Intersects(s.geography,eligible) AND ST_Relate(s.geography,eligible,'T********')
        AND (s.manifest_sha256 IN (SELECT jsonb_array_elements_text(inputs->'sourceManifestSha256s'))
          OR EXISTS(SELECT 1 FROM rockdev.discovery_source_acquisitions a JOIN rockdev.national_acquisition_cells c ON c.id=a.cell_id
            WHERE a.manifest_sha256=s.manifest_sha256 AND c.plan_id=(inputs->>'acquisitionPlanId')::uuid))
      ORDER BY s.manifest_sha256 LIMIT 257 LOOP
      source_count:=source_count+1;
      IF source_count>256 THEN RETURN jsonb_build_object('state','BLOCKED','reason','SOURCE_RESOLUTION_BUDGET');END IF;
      required_count:=required_count+1;
      SELECT j.* INTO job FROM rockdev.discovery_scan_footprints f JOIN rockdev.discovery_jobs j ON j.id=f.job_id
        WHERE f.cell_key=md5(jsonb_build_array(source.source_id,3763,jsonb_build_array(x*512,y*512,(x+1)*512,(y+1)*512))::text)
          AND f.source_manifest_sha256=source.manifest_sha256 AND j.state<>'CANCELLED'
          AND rockdev.scanning_payload_compatible(j.payload,inputs,mask)
        ORDER BY (j.state IN ('COMPLETED','NO_DATA')) DESC,j.queued_at DESC,j.id DESC LIMIT 1;
      IF job.id IS NULL THEN any_pending:=true;reason:='REQUIRED_SCAN_PENDING';CONTINUE;END IF;
      IF job.state IN ('QUEUED','RUNNING') THEN
        any_pending:=true;
        IF job.failure_code IS NOT NULL THEN any_blocked:=true;reason:=job.failure_code;END IF;
      ELSIF job.state IN ('COMPLETED','NO_DATA') THEN
        SELECT count(*) INTO publications FROM rockdev.discovery_map_publications WHERE scan_job_id=job.id;
        IF publications=0 THEN
          any_pending:=true;reason:='MAP_PUBLICATION_PENDING';
          IF EXISTS(SELECT 1 FROM rockdev.discovery_jobs p WHERE p.kind='PUBLISH_MAP_LAYERS' AND p.payload->>'scanJobId'=job.id::text
            AND p.state IN ('QUEUED','RUNNING') AND p.failure_code IS NOT NULL) THEN any_blocked:=true;reason:='MAP_PUBLICATION_FAILED';END IF;
        ELSE publication_count:=publication_count+1;
          any_scanned:=any_scanned OR EXISTS(SELECT 1 FROM rockdev.discovery_map_publications WHERE scan_job_id=job.id AND valid_core_pixels>0);
        END IF;
      ELSIF job.state='SKIPPED' THEN
        -- Only the current full-core policy or an explicit skip can resolve the
        -- entire cell. A historical source-specific skip proves no remainder.
        any_pending:=true;reason:='CURRENT_POLICY_SCAN_PENDING';
      END IF;
    END LOOP;
    IF source_count=0 AND (acquisition_count=0 OR acquisition_waiting) THEN any_pending:=true;reason:='REQUIRED_INPUT_UNRESOLVED';END IF;
  END LOOP;
  RETURN jsonb_build_object('state',CASE WHEN any_blocked THEN 'BLOCKED' WHEN any_pending THEN 'PENDING'
    WHEN any_scanned THEN 'SCANNED' ELSE 'UNAVAILABLE' END,
    'reason',CASE WHEN any_blocked OR any_pending THEN reason WHEN any_scanned THEN NULL ELSE 'VERIFIED_NO_USABLE_DATA' END,
    'requiredScans',required_count,'published',publication_count,'maskSha256',mask->>'sha256');
END $fn$;

-- Recompute current progress in bounded maintenance passes. Completion events,
-- frozen snapshots and their original hashes remain untouched.
INSERT INTO rockdev.scanning_dirty_cells(cell_x,cell_y)
 SELECT DISTINCT cell_x,cell_y FROM rockdev.scanning_cell_progress p
 JOIN rockdev.scanning_control c ON c.execution_id=p.execution_id
 WHERE p.state IN ('PENDING','BLOCKED')
 UNION SELECT cell_x,cell_y FROM rockdev.scanning_manual_cells WHERE state IN ('PENDING','BLOCKED')
 ON CONFLICT DO NOTHING;
REVOKE ALL ON TABLE rockdev.discovery_scanner_retirements FROM PUBLIC;
REVOKE ALL ON FUNCTION rockdev.discovery_scanner_job_active(rockdev.discovery_jobs),
 rockdev.discovery_lidar_only_admission(),rockdev.scanning_job_allowed(rockdev.discovery_jobs) FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
 GRANT SELECT ON rockdev.discovery_scanner_retirements TO rockdev_api;
 GRANT EXECUTE ON FUNCTION rockdev.discovery_scanner_job_active(rockdev.discovery_jobs),rockdev.scanning_job_allowed(rockdev.discovery_jobs) TO rockdev_api;
END IF;END $$;

-- Refresh derived context under the LiDAR-only policy; prior assessments remain immutable.
INSERT INTO rockdev.discovery_context_epochs(source_kind,detail)
VALUES('BOOTSTRAP','{"reason":"Image scanner and visual surface inference retired"}');

CREATE OR REPLACE VIEW rockdev.discovery_current_evidence WITH (security_invoker=true) AS
WITH active AS (
  SELECT DISTINCT ON(modality) modality,model_sha256 FROM rockdev.discovery_model_activations
  ORDER BY modality,created_at DESC,id DESC
), scans AS (
  SELECT id,queued_at,completed_at,'LIDAR'::text modality,
    payload->'terrain'->'source'->>'sourceId' source_id,
    payload->'terrain'->'source'->>'nativeCrs' native_crs,
    payload->'terrain'->'cell'->'bounds' cell
  FROM rockdev.discovery_jobs WHERE kind='SCAN' AND state='COMPLETED' AND payload ? 'terrain'
), latest_scans AS (
  SELECT DISTINCT ON(modality,source_id,native_crs,cell) id,modality,source_id
  FROM scans WHERE source_id IS NOT NULL AND native_crs IS NOT NULL AND cell IS NOT NULL
  -- Request order prevents a delayed older scan from restoring an old policy.
  ORDER BY modality,source_id,native_crs,cell,queued_at DESC,completed_at DESC,id DESC
), current_candidates AS MATERIALIZED (
  SELECT c.id,c.object_id FROM rockdev.discovery_candidates c JOIN rockdev.discovery_jobs j ON j.id=c.job_id
  JOIN latest_scans scan ON scan.id=c.job_id AND scan.modality=c.modality AND scan.source_id=c.source_id
  LEFT JOIN active a ON a.modality=c.modality
  WHERE c.modality='LIDAR' AND (c.engine='GEOMETRY'
    OR (c.engine='TERRAIN_FCN' AND j.payload->'models'->'lidar'->>'sha256'=a.model_sha256))
), human_objects AS (
  SELECT object_id FROM rockdev.discovery_observations
  UNION SELECT object_id FROM rockdev.discovery_reviewed_objects
  UNION SELECT o.id FROM rockdev.discovery_objects o JOIN rockdev.boulders b ON b.id=o.boulder_id WHERE b.tombstoned_at IS NULL
  UNION SELECT link.object_id FROM rockdev.discovery_boulder_links link JOIN rockdev.boulders b ON b.id=link.boulder_id WHERE b.tombstoned_at IS NULL
), retained AS (
  SELECT * FROM current_candidates
  UNION ALL
  -- Human-reviewed objects survive a detector miss or model change. Historical
  -- inference is only a fallback when that object has no current scan evidence;
  -- it neither invents absence nor contributes obsolete scores to a new result.
  SELECT c.id,c.object_id FROM rockdev.discovery_candidates c JOIN rockdev.discovery_jobs j ON j.id=c.job_id
  JOIN human_objects h ON h.object_id=c.object_id
  WHERE c.modality='LIDAR' AND j.state='COMPLETED' AND NOT EXISTS(SELECT 1 FROM current_candidates n WHERE n.object_id=c.object_id)
), chosen AS (
  SELECT DISTINCT ON(c.object_id,c.modality,c.engine,c.source_id) c.id
  FROM retained r JOIN rockdev.discovery_candidates c ON c.id=r.id
  ORDER BY c.object_id,c.modality,c.engine,c.source_id,c.created_at DESC,c.id DESC
)
SELECT c.* FROM chosen s JOIN rockdev.discovery_candidates c ON c.id=s.id
WHERE c.modality='LIDAR';
