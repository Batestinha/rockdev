CREATE FUNCTION rockdev.scanning_publication_allowed(j rockdev.discovery_jobs) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT rockdev.scanning_job_allowed(j) OR (
   NOT EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory=j.territory AND paused)
   AND EXISTS(SELECT 1 FROM rockdev.scanning_job_decisions d CROSS JOIN rockdev.scanning_control c
     WHERE d.job_id=j.id AND d.execution_id IS DISTINCT FROM c.execution_id))
$$;

ALTER FUNCTION rockdev.discovery_acquisition_advances_geography(rockdev.national_acquisition_cells)
  RENAME TO discovery_legacy_acquisition_advances_geography;
CREATE FUNCTION rockdev.discovery_acquisition_advances_geography(a rockdev.national_acquisition_cells) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL)
   THEN rockdev.discovery_legacy_acquisition_advances_geography(a)
   ELSE rockdev.scanning_acquisition_allowed(a.cell_x,a.cell_y) AND NOT EXISTS(
     SELECT 1 FROM rockdev.discovery_jobs j WHERE j.territory='MAINLAND' AND j.kind IN ('SCAN','REGISTER_SOURCE','PUBLISH_MAP_LAYERS')
     AND j.state IN ('QUEUED','RUNNING') AND (j.state='RUNNING' OR j.retry_after<=clock_timestamp())
     AND rockdev.scanning_job_allowed(j)) END
$$;

CREATE FUNCTION rockdev.scanning_compiled_insert_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM rockdev.scanning_plan_builds WHERE revision=NEW.revision AND state<>'BUILDING') THEN
    RAISE EXCEPTION 'A completed scanning preview is sealed'; END IF;
  RETURN NEW;
END $$;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['scanning_plan_grid','scanning_plan_points','scanning_plan_stages','scanning_plan_cells','scanning_acquisition_frontier'] LOOP
  EXECUTE format('CREATE TRIGGER %I BEFORE INSERT ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.scanning_compiled_insert_guard()',t||'_sealed',t);
 END LOOP;
 FOREACH t IN ARRAY ARRAY['scanning_acquisition_frontier','scanning_manual_registration_passes'] LOOP
  EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record()',t||'_no_truncate',t);
 END LOOP;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
  GRANT EXECUTE ON FUNCTION rockdev.scanning_publication_allowed(rockdev.discovery_jobs),
    rockdev.discovery_acquisition_advances_geography(rockdev.national_acquisition_cells),
    rockdev.discovery_legacy_acquisition_advances_geography(rockdev.national_acquisition_cells) TO rockdev_api;
 END IF;
END $$;
REVOKE ALL ON FUNCTION rockdev.scanning_publication_allowed(rockdev.discovery_jobs),
  rockdev.discovery_acquisition_advances_geography(rockdev.national_acquisition_cells),
  rockdev.discovery_legacy_acquisition_advances_geography(rockdev.national_acquisition_cells) FROM PUBLIC;

CREATE OR REPLACE FUNCTION rockdev.scanning_cell_resolution(x integer,y integer,inputs jsonb,mask jsonb,execution uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $fn$
DECLARE core public.geometry;eligible public.geometry;acquisition_count integer;acquisition_waiting boolean;acquisition_failed boolean;
  required text;source record;job rockdev.discovery_jobs;source_count integer;any_scanned boolean:=false;any_pending boolean:=false;
  any_blocked boolean:=false;reason text;publication_count integer:=0;required_count integer:=0;publications integer;skip_reason text;
BEGIN
  SELECT a.reason INTO skip_reason FROM rockdev.scanning_administrative_skips a
    WHERE a.execution_id=execution AND a.cell_x=x AND a.cell_y=y LIMIT 1;
  IF skip_reason IS NOT NULL THEN RETURN jsonb_build_object('state','SKIPPED','reason',skip_reason,'administrative',true);END IF;
  IF (mask->>'fullyExcluded')::boolean THEN RETURN jsonb_build_object('state','SKIPPED','reason','POLICY_EXCLUDED_CORE','maskSha256',mask->>'sha256');END IF;
  core:=ST_Transform(ST_MakeEnvelope(x*512,y*512,(x+1)*512,(y+1)*512,3763),4326);
  eligible:=CASE WHEN mask ? 'geometry' THEN ST_Difference(core,ST_SetSRID(ST_GeomFromGeoJSON(mask->'geometry'),4326)) ELSE core END;
  SELECT count(*),coalesce(bool_or(a.state NOT IN ('EMPTY','COMPLETED')),true),coalesce(bool_or(a.state='FAILED'),false)
    INTO acquisition_count,acquisition_waiting,acquisition_failed FROM rockdev.national_acquisition_cells a
    WHERE a.plan_id=(inputs->>'acquisitionPlanId')::uuid
      AND a.cell_x BETWEEN floor(x*512.0/8000)::int AND ceil((x+1)*512.0/8000)::int-1
      AND a.cell_y BETWEEN floor(y*512.0/8000)::int AND ceil((y+1)*512.0/8000)::int-1;
  IF acquisition_count=0 OR acquisition_waiting THEN any_pending:=true;reason:='SOURCE_REGISTRATION_PENDING';END IF;
  IF acquisition_failed THEN any_blocked:=true;reason:='SOURCE_ACQUISITION_FAILED';END IF;
  FOR required IN SELECT jsonb_array_elements_text(inputs->'requiredModalities') LOOP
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

CREATE OR REPLACE FUNCTION rockdev.scanning_acquisition_dirty() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
BEGIN
  INSERT INTO rockdev.scanning_dirty_cells(cell_x,cell_y)
    SELECT p.cell_x,p.cell_y FROM rockdev.scanning_control c JOIN rockdev.scanning_plan_cells p ON p.revision=c.revision
    WHERE p.stage_id IS NOT NULL AND p.cell_x BETWEEN floor(NEW.cell_x*8000.0/512)::int AND ceil((NEW.cell_x+1)*8000.0/512)::int-1
      AND p.cell_y BETWEEN floor(NEW.cell_y*8000.0/512)::int AND ceil((NEW.cell_y+1)*8000.0/512)::int-1
    UNION SELECT m.cell_x,m.cell_y FROM rockdev.scanning_manual_cells m
      WHERE m.state IN ('PENDING','BLOCKED') AND m.cell_x BETWEEN floor(NEW.cell_x*8000.0/512)::int AND ceil((NEW.cell_x+1)*8000.0/512)::int-1
      AND m.cell_y BETWEEN floor(NEW.cell_y*8000.0/512)::int AND ceil((NEW.cell_y+1)*8000.0/512)::int-1
    ON CONFLICT(cell_x,cell_y) DO UPDATE SET changed_at=clock_timestamp();
  RETURN NEW;
END $fn$;
