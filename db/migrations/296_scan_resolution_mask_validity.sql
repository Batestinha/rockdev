-- GeoJSON coordinate rounding can collapse a shoreline ring or make rings
-- touch. Normalize the derived polygon used for overlay, without modifying
-- the immutable source mask, adding buffers, or treating missing points as
-- absence. MakeValid retains polygon holes and separates touching parts.

CREATE OR REPLACE FUNCTION rockdev.discovery_record_scan_resolution() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE gen bigint;crs integer;bounds jsonb;mask jsonb;core_native public.geometry;core_geo public.geometry;
  excluded_native public.geometry;assessed_native public.geometry;measurement jsonb;coverage jsonb;key text;
BEGIN
 IF NEW.kind<>'SCAN' OR NOT (NEW.payload ? 'terrain') THEN RETURN NEW; END IF;
 bounds:=NEW.payload#>'{terrain,cell,bounds}';
 crs:=substring(NEW.payload#>>'{terrain,source,nativeCrs}' from 6)::integer;
 core_native:=ST_MakeEnvelope((bounds->>0)::float,(bounds->>1)::float,(bounds->>2)::float,(bounds->>3)::float,crs);
 core_geo:=ST_Transform(core_native,4326);gen:=rockdev.discovery_evidence_generation(NEW.payload);
 IF gen>0 AND (TG_OP='INSERT' AND NEW.state IN ('QUEUED','RUNNING','COMPLETED') OR NEW.state='COMPLETED' AND OLD.state IS DISTINCT FROM 'COMPLETED') THEN
   IF (bounds->>2)::float-(bounds->>0)::float<>512 OR (bounds->>3)::float-(bounds->>1)::float<>512 THEN
     RAISE EXCEPTION 'REPLACEMENT_CELL: expected a 512 metre scan cell';
   END IF;
   mask:=NEW.payload#>'{terrain,scanPolicyMask}';
   IF mask->>'version' IS DISTINCT FROM 'mandatory-exclusion-v2' OR NOT EXISTS(SELECT 1 FROM rockdev.discovery_water_snapshots w JOIN rockdev.geographic_search_snapshots s USING(snapshot_id)
     WHERE w.snapshot_id=mask->>'waterSnapshotId' AND s.coverage->>'state'='READY' AND w.source_sha256=s.source_sha256 AND 'MAINLAND'=ANY(w.territories)) THEN RAISE EXCEPTION 'REPLACEMENT_MASK: verified mandatory policy is required'; END IF;
   excluded_native:=CASE WHEN mask->'geometry' IS NULL OR mask->'geometry'='null'::jsonb
     THEN ST_GeomFromText('MULTIPOLYGON EMPTY',crs)
     ELSE ST_Intersection(core_native,ST_CollectionExtract(ST_MakeValid(ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON(mask->'geometry'),4326),crs)),3)) END;
   assessed_native:=ST_GeomFromText('MULTIPOLYGON EMPTY',crs);
   IF NEW.state='COMPLETED' THEN
     SELECT evidence INTO measurement FROM rockdev.discovery_scan_metrics WHERE scan_job_id=NEW.id AND measurement_kind='POINTS';
     coverage:=measurement->'coverage';
     IF coverage->>'contract' IS DISTINCT FROM 'topomare.rockdev.point-coverage.v1' OR
       coverage->>'maximumSupportEdgeMetres' IS DISTINCT FROM '2' OR
       coverage->>'minimumSupportPoints' IS DISTINCT FROM '10' OR coverage->>'supportRadiusMetres' IS DISTINCT FROM '1.5' OR
       coverage->>'contextMarginMetres' IS DISTINCT FROM '4' OR measurement->>'maskSha256' IS DISTINCT FROM mask->>'sha256' THEN
       RAISE EXCEPTION 'REPLACEMENT_COVERAGE: a complete spatial point receipt is required';
     END IF;
     IF coverage->'assessed'<>'null'::jsonb THEN assessed_native:=ST_SetSRID(ST_GeomFromGeoJSON(coverage->'assessed'),crs); END IF;
     IF GeometryType(assessed_native) NOT IN ('POLYGON','MULTIPOLYGON') OR NOT ST_IsValid(assessed_native) OR ST_Area(ST_Difference(assessed_native,core_native))>0.000001 OR
       ST_Area(ST_Intersection(assessed_native,excluded_native))>0.000001 OR
       abs(ST_Area(assessed_native)-(coverage->>'assessedSquareMetres')::float)>0.001 OR
       (measurement->>'eligibleCorePoints')::bigint=0 AND NOT ST_IsEmpty(assessed_native) THEN
       RAISE EXCEPTION 'REPLACEMENT_COVERAGE: unsupported, invalid or out-of-cell coverage';
     END IF;
   END IF;
   key:=NEW.id::text||CASE WHEN NEW.state='COMPLETED' THEN ':SCAN' ELSE ':ATTEMPT' END;
   INSERT INTO rockdev.discovery_scan_resolutions(resolution_key,generation,kind,job_id,native_crs,cell_x,cell_y,core,assessed,excluded,mask_sha256,provenance)
   VALUES(key,gen,CASE WHEN NEW.state='COMPLETED' THEN 'SCAN' ELSE 'ATTEMPT' END,NEW.id,crs,
     floor((bounds->>0)::float/512)::integer,floor((bounds->>1)::float/512)::integer,core_geo,ST_Transform(assessed_native,4326),
     ST_Transform(excluded_native,4326),mask->>'sha256',jsonb_build_object('workSha256',NEW.work_sha256,'mask',mask,
       'sourceManifestSha256',NEW.payload#>>'{terrain,sourceManifestSha256}','sourceId',NEW.payload#>>'{terrain,source,sourceId}',
       'measurementSha256',(SELECT evidence_sha256 FROM rockdev.discovery_scan_metrics WHERE scan_job_id=NEW.id AND measurement_kind='POINTS')))
   ON CONFLICT(resolution_key) DO NOTHING;
 END IF;
 -- This also handles an old job completing after a newer geographic decision.
 IF gen>0 OR NEW.state='COMPLETED' THEN PERFORM rockdev.reconcile_discovery_candidate_coverage(core_geo); END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION rockdev.discovery_record_policy_resolution() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE inputs jsonb;gen bigint;core public.geometry;excluded public.geometry;
BEGIN
 -- Copied historical cells and administrative skips are not new assessments.
 IF NEW.state NOT IN ('PENDING','BLOCKED') OR NEW.detail ? 'preservedFromBatch' THEN RETURN NEW; END IF;
 SELECT b.inputs INTO inputs FROM rockdev.scanning_manual_batches b WHERE b.id=NEW.request_id;
 gen:=rockdev.discovery_evidence_generation(jsonb_build_object('configuration',inputs->'configuration'));
 IF gen=0 THEN RETURN NEW; END IF;
 IF NEW.mask->>'version' IS DISTINCT FROM 'mandatory-exclusion-v2' OR NOT EXISTS(
   SELECT 1 FROM rockdev.discovery_water_snapshots w JOIN rockdev.geographic_search_snapshots s USING(snapshot_id)
   WHERE w.snapshot_id=NEW.mask->>'waterSnapshotId' AND s.coverage->>'state'='READY' AND w.source_sha256=s.source_sha256 AND 'MAINLAND'=ANY(w.territories)) THEN
   RAISE EXCEPTION 'REPLACEMENT_MASK: verified mandatory policy is required';
 END IF;
 core:=ST_Transform(ST_MakeEnvelope(NEW.cell_x*512,NEW.cell_y*512,(NEW.cell_x+1)*512,(NEW.cell_y+1)*512,3763),4326);
 excluded:=CASE WHEN NEW.mask->'geometry' IS NULL OR NEW.mask->'geometry'='null'::jsonb THEN ST_GeomFromText('MULTIPOLYGON EMPTY',4326)
   ELSE ST_Intersection(core,ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(NEW.mask->'geometry'),4326)),3)) END;
 INSERT INTO rockdev.discovery_scan_resolutions(resolution_key,generation,kind,batch_id,native_crs,cell_x,cell_y,core,assessed,excluded,mask_sha256,provenance)
 VALUES(NEW.request_id::text||':'||NEW.cell_x||':'||NEW.cell_y,gen,'POLICY',NEW.request_id,3763,NEW.cell_x,NEW.cell_y,core,
   ST_GeomFromText('MULTIPOLYGON EMPTY',4326),excluded,NEW.mask->>'sha256',jsonb_build_object('mask',NEW.mask,'inputs',inputs))
 ON CONFLICT(resolution_key) DO NOTHING;
 PERFORM rockdev.reconcile_discovery_candidate_coverage(core);
 RETURN NEW;
END $$;
