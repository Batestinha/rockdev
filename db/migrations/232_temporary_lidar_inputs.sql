-- Human LiDAR raster maps are retired; source metadata and completed evidence remain immutable.
CREATE TABLE rockdev.discovery_scan_metrics(
  scan_job_id uuid PRIMARY KEY REFERENCES rockdev.discovery_jobs(id),
  source_sha256 text NOT NULL REFERENCES rockdev.discovery_sources(manifest_sha256),
  native_crs integer NOT NULL CHECK(native_crs IN (3763,5014,5015,5016)),cell_x integer NOT NULL,cell_y integer NOT NULL,
  native_resolution double precision NOT NULL CHECK(native_resolution>0),
  valid_core_pixels integer NOT NULL CHECK(valid_core_pixels>=0),
  total_core_pixels integer NOT NULL CHECK(total_core_pixels>0 AND valid_core_pixels<=total_core_pixels),
  geography public.geometry(MultiPolygon,4326) NOT NULL CHECK(public.ST_IsValid(geography) AND NOT public.ST_IsEmpty(geography)),
  evidence jsonb NOT NULL,evidence_sha256 text NOT NULL CHECK(evidence_sha256~'^[a-f0-9]{64}$'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX discovery_scan_metrics_geography ON rockdev.discovery_scan_metrics USING gist(geography);
CREATE TRIGGER discovery_scan_metrics_immutable BEFORE UPDATE OR DELETE ON rockdev.discovery_scan_metrics
 FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER discovery_scan_metrics_no_truncate BEFORE TRUNCATE ON rockdev.discovery_scan_metrics
 FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();

CREATE FUNCTION rockdev.discovery_raster_retirement_admission() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$ BEGIN
 IF NEW.kind='PUBLISH_MAP_LAYERS' AND NEW.state IN ('QUEUED','RUNNING') THEN
  NEW.state:='CANCELLED';NEW.failure_code:='RASTER_MAPS_RETIRED';NEW.lease_id:=NULL;NEW.lease_until:=NULL;
  NEW.runtime_progress:=NULL;NEW.finished_at:=clock_timestamp();
 END IF;RETURN NEW;END $$;
CREATE TRIGGER discovery_raster_retirement_admission BEFORE INSERT OR UPDATE ON rockdev.discovery_jobs
 FOR EACH ROW EXECUTE FUNCTION rockdev.discovery_raster_retirement_admission();
UPDATE rockdev.discovery_jobs SET state='CANCELLED',failure_code='RASTER_MAPS_RETIRED',lease_id=NULL,
 lease_until=NULL,runtime_progress=NULL,finished_at=clock_timestamp()
 WHERE kind='PUBLISH_MAP_LAYERS' AND state IN ('QUEUED','RUNNING');
ALTER FUNCTION rockdev.scanning_job_allowed(rockdev.discovery_jobs) RENAME TO scanning_job_allowed_v231;
CREATE FUNCTION rockdev.scanning_job_allowed(j rockdev.discovery_jobs) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT j.kind<>'PUBLISH_MAP_LAYERS' AND rockdev.scanning_job_allowed_v231(j)
$$;
ALTER TABLE rockdev.discovery_storage_retention_events DROP CONSTRAINT discovery_storage_retention_events_scope_check;
ALTER TABLE rockdev.discovery_storage_retention_events ADD CONSTRAINT discovery_storage_retention_events_scope_check
 CHECK(scope IN ('DISCOVERY_SCRATCH','RETIRED_MAP_ARCHIVE','RETIRED_MAP_CACHE','TEMPORARY_SCAN_ARTIFACT'));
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
        -- Acknowledged detector results resolve the cell independently of
        -- retired human map products. NO_DATA keeps its verified empty state.
        IF EXISTS(SELECT 1 FROM rockdev.discovery_receipts r WHERE r.job_id=job.id
          AND r.receipt->>'status'=job.state) THEN
          publication_count:=publication_count+1;
          any_scanned:=any_scanned OR job.state='COMPLETED';
        ELSE any_pending:=true;reason:='SCAN_RECEIPT_PENDING';END IF;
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

INSERT INTO rockdev.scanning_dirty_cells(cell_x,cell_y)
 SELECT DISTINCT p.cell_x,p.cell_y FROM rockdev.scanning_cell_progress p
 JOIN rockdev.scanning_control c ON c.execution_id=p.execution_id WHERE p.state IN ('PENDING','BLOCKED')
 UNION SELECT cell_x,cell_y FROM rockdev.scanning_manual_cells WHERE state IN ('PENDING','BLOCKED')
 ON CONFLICT DO NOTHING;
REVOKE ALL ON TABLE rockdev.discovery_scan_metrics FROM PUBLIC;
REVOKE ALL ON FUNCTION rockdev.discovery_raster_retirement_admission(),rockdev.scanning_job_allowed(rockdev.discovery_jobs) FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
 GRANT SELECT,INSERT ON rockdev.discovery_scan_metrics TO rockdev_api;
 GRANT EXECUTE ON FUNCTION rockdev.scanning_job_allowed(rockdev.discovery_jobs) TO rockdev_api;
END IF;END $$;
