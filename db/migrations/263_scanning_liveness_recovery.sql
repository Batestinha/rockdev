-- Resolve only the part of a scan cell that belongs to the immutable mainland
-- boundary captured with the scanning plan. Sources outside that frozen
-- boundary must not keep a coastal cell pending forever.
CREATE OR REPLACE FUNCTION rockdev.scanning_cell_resolution(x integer,y integer,inputs jsonb,mask jsonb,execution uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $fn$
DECLARE core public.geometry;eligible public.geometry;mask_geometry public.geometry;mainland_boundary public.geometry;
  acquisition_count integer;acquisition_waiting boolean;acquisition_failed boolean;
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
  SELECT boundary INTO mainland_boundary FROM rockdev.dgt_reviewed_mainland_boundaries
    WHERE id=(inputs->>'mainlandBoundaryId')::uuid;
  IF mainland_boundary IS NULL THEN
    RETURN jsonb_build_object('state','BLOCKED','reason','FROZEN_MAINLAND_BOUNDARY_MISSING',
      'requiredScans',0,'published',0,'maskSha256',mask->>'sha256');
  END IF;
  eligible:=ST_Intersection(eligible,mainland_boundary);
  IF ST_IsEmpty(eligible) THEN
    RETURN jsonb_build_object('state','UNAVAILABLE','reason','OUTSIDE_FROZEN_MAINLAND_BOUNDARY',
      'requiredScans',0,'published',0,'maskSha256',mask->>'sha256');
  END IF;
  -- A legacy completed download is not a registered scanner input. Keep the
  -- selection alive so the normal acquisition bridge can register its receipt.
  -- QUEUED/PREVIEW/DOWNLOAD/REGISTER likewise remain ordinary pending work.
  SELECT count(*),coalesce(bool_or(a.state NOT IN ('EMPTY','COMPLETED') OR
      (a.state='COMPLETED' AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_source_acquisitions association
        JOIN rockdev.discovery_sources registered ON registered.manifest_sha256=association.manifest_sha256
        WHERE association.cell_id=a.id AND registered.modality='LIDAR'))),true),coalesce(bool_or(a.state='FAILED'),false)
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

-- Function semantics changed without a discovery-job transition, so replay all
-- unresolved cells through the ordinary bounded maintenance reconciler.
INSERT INTO rockdev.scanning_dirty_cells(cell_x,cell_y)
 SELECT DISTINCT p.cell_x,p.cell_y FROM rockdev.scanning_cell_progress p
 JOIN rockdev.scanning_control c ON c.execution_id=p.execution_id WHERE p.state IN ('PENDING','BLOCKED')
 UNION SELECT cell_x,cell_y FROM rockdev.scanning_manual_cells WHERE state IN ('PENDING','BLOCKED')
 ON CONFLICT(cell_x,cell_y) DO UPDATE SET changed_at=clock_timestamp();
