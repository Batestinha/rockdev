-- Source identities remain provenance. Geographic decisions supersede inference.
-- Old aggregate-only receipts deliberately create no replacement coverage.
CREATE SEQUENCE rockdev.discovery_result_generation AS bigint MAXVALUE 9007199254740991;
-- Registrations without a scheduling request still need stable retry identity.
CREATE TABLE rockdev.discovery_registration_generations (
 request_sha256 text PRIMARY KEY CHECK(request_sha256 ~ '^[a-f0-9]{64}$'),
 generation bigint NOT NULL UNIQUE DEFAULT nextval('rockdev.discovery_result_generation'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER discovery_registration_generation_immutable BEFORE UPDATE OR DELETE ON rockdev.discovery_registration_generations
 FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER discovery_registration_generation_no_truncate BEFORE TRUNCATE ON rockdev.discovery_registration_generations
 FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
REVOKE ALL ON rockdev.discovery_registration_generations FROM PUBLIC;
GRANT SELECT,INSERT ON rockdev.discovery_registration_generations TO rockdev_api;
CREATE TABLE rockdev.discovery_scan_resolutions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  resolution_key text NOT NULL UNIQUE,
  generation bigint NOT NULL CHECK(generation BETWEEN 1 AND 9007199254740991),
  kind text NOT NULL CHECK(kind IN ('ATTEMPT','SCAN','POLICY')),
  job_id uuid REFERENCES rockdev.discovery_jobs(id),
  batch_id uuid REFERENCES rockdev.scanning_manual_batches(id),
  native_crs integer NOT NULL,cell_x integer NOT NULL,cell_y integer NOT NULL,
  core public.geometry(Geometry,4326) NOT NULL,
  assessed public.geometry(Geometry,4326) NOT NULL,
  excluded public.geometry(Geometry,4326) NOT NULL,
  mask_sha256 text NOT NULL CHECK(mask_sha256 ~ '^[a-f0-9]{64}$'),
  provenance jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK(ST_IsValid(core) AND NOT ST_IsEmpty(core) AND ST_IsValid(assessed) AND ST_IsValid(excluded)),
  CHECK((kind='POLICY' AND batch_id IS NOT NULL AND job_id IS NULL) OR (kind<>'POLICY' AND job_id IS NOT NULL))
);
CREATE INDEX discovery_candidate_footprint_replacement ON rockdev.discovery_candidates USING gist(footprint) WHERE modality='LIDAR';
CREATE INDEX discovery_scan_resolution_geometry ON rockdev.discovery_scan_resolutions USING gist(core);
CREATE INDEX discovery_scan_resolution_generation ON rockdev.discovery_scan_resolutions(generation);
CREATE TRIGGER discovery_scan_resolution_immutable BEFORE UPDATE OR DELETE ON rockdev.discovery_scan_resolutions
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER discovery_scan_resolution_no_truncate BEFORE TRUNCATE ON rockdev.discovery_scan_resolutions
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();

-- Rebuildable projection; all decisions and their provenance above are immutable.
CREATE TABLE rockdev.discovery_candidate_coverage (
  candidate_id uuid PRIMARY KEY REFERENCES rockdev.discovery_candidates(id),
  state text NOT NULL CHECK(state IN ('STALE','REPLACED','EXCLUDED')),
  generation bigint NOT NULL,resolution_ids bigint[] NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE FUNCTION rockdev.discovery_evidence_generation(payload jsonb) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT CASE WHEN payload#>>'{configuration,coverageVersion}'='native-point-coverage-v1'
   AND payload#>>'{configuration,resultGeneration}' ~ '^[1-9][0-9]{0,15}$'
   THEN (payload#>>'{configuration,resultGeneration}')::bigint ELSE 0 END
$$;
CREATE FUNCTION rockdev.reconcile_discovery_candidate_coverage(scope public.geometry) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,public AS $$
 WITH candidates AS MATERIALIZED (
   SELECT c.id,c.footprint,rockdev.discovery_evidence_generation(j.payload) generation
   FROM rockdev.discovery_candidates c JOIN rockdev.discovery_jobs j ON j.id=c.job_id
   WHERE c.modality='LIDAR' AND j.state='COMPLETED' AND c.footprint && scope AND ST_Intersects(c.footprint,scope)
 ), decisions AS (
   SELECT c.id,r.generation,r.ids,CASE WHEN policy.excluded THEN 'EXCLUDED'
     WHEN ST_CoveredBy(c.footprint,r.assessed) THEN 'REPLACED' ELSE 'STALE' END state
   FROM candidates c
   CROSS JOIN LATERAL (
     SELECT max(s.generation) generation,array_agg(s.id ORDER BY s.id) ids,ST_UnaryUnion(ST_Collect(s.assessed)) assessed
     FROM rockdev.discovery_scan_resolutions s WHERE s.generation>c.generation
       AND s.core && c.footprint AND ST_Intersects(s.core,c.footprint)
   ) r
   CROSS JOIN LATERAL (
     SELECT coalesce(bool_or(ST_Area(ST_Intersection(latest.excluded,c.footprint))>0),false) excluded
     FROM (SELECT DISTINCT ON(s.native_crs,s.cell_x,s.cell_y) s.excluded
       FROM rockdev.discovery_scan_resolutions s WHERE s.generation>c.generation
         AND s.core && c.footprint AND ST_Intersects(s.core,c.footprint)
       ORDER BY s.native_crs,s.cell_x,s.cell_y,s.generation DESC,s.id DESC) latest
   ) policy WHERE r.generation IS NOT NULL
 ) INSERT INTO rockdev.discovery_candidate_coverage(candidate_id,state,generation,resolution_ids)
 SELECT id,state,generation,ids FROM decisions
 ON CONFLICT(candidate_id) DO UPDATE SET state=excluded.state,generation=excluded.generation,
   resolution_ids=excluded.resolution_ids,updated_at=clock_timestamp()
$$;

CREATE FUNCTION rockdev.discovery_record_scan_resolution() RETURNS trigger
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
     ELSE ST_Intersection(core_native,ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON(mask->'geometry'),4326),crs)) END;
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
CREATE TRIGGER discovery_record_scan_resolution AFTER INSERT OR UPDATE OF state ON rockdev.discovery_jobs
 FOR EACH ROW EXECUTE FUNCTION rockdev.discovery_record_scan_resolution();

CREATE FUNCTION rockdev.discovery_record_policy_resolution() RETURNS trigger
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
   ELSE ST_Intersection(core,ST_SetSRID(ST_GeomFromGeoJSON(NEW.mask->'geometry'),4326)) END;
 INSERT INTO rockdev.discovery_scan_resolutions(resolution_key,generation,kind,batch_id,native_crs,cell_x,cell_y,core,assessed,excluded,mask_sha256,provenance)
 VALUES(NEW.request_id::text||':'||NEW.cell_x||':'||NEW.cell_y,gen,'POLICY',NEW.request_id,3763,NEW.cell_x,NEW.cell_y,core,
   ST_GeomFromText('MULTIPOLYGON EMPTY',4326),excluded,NEW.mask->>'sha256',jsonb_build_object('mask',NEW.mask,'inputs',inputs))
 ON CONFLICT(resolution_key) DO NOTHING;
 PERFORM rockdev.reconcile_discovery_candidate_coverage(core);
 RETURN NEW;
END $$;
CREATE TRIGGER discovery_record_policy_resolution AFTER INSERT ON rockdev.scanning_manual_cells
 FOR EACH ROW EXECUTE FUNCTION rockdev.discovery_record_policy_resolution();

-- A generation is part of work identity: a requested rescan cannot reuse its
-- predecessor's completion, while retries within the same request still can.
ALTER FUNCTION rockdev.scanning_payload_compatible(jsonb,jsonb,jsonb) RENAME TO scanning_payload_compatible_v289;
CREATE FUNCTION rockdev.scanning_payload_compatible(payload jsonb,inputs jsonb,mask jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT rockdev.scanning_payload_compatible_v289(payload,inputs,mask) AND
   CASE WHEN inputs#>>'{configuration,coverageVersion}'='native-point-coverage-v1' THEN
     rockdev.discovery_evidence_generation(payload)=rockdev.discovery_evidence_generation(jsonb_build_object('configuration',inputs->'configuration'))
     AND payload#>>'{configuration,scannerRevision}' IS NOT DISTINCT FROM inputs#>>'{configuration,scannerRevision}'
   ELSE true END
$$;

REVOKE ALL ON rockdev.discovery_scan_resolutions,rockdev.discovery_candidate_coverage FROM PUBLIC;
REVOKE ALL ON FUNCTION rockdev.discovery_evidence_generation(jsonb),rockdev.reconcile_discovery_candidate_coverage(public.geometry),
 rockdev.discovery_record_scan_resolution(),rockdev.discovery_record_policy_resolution(),rockdev.scanning_payload_compatible(jsonb,jsonb,jsonb) FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
 GRANT USAGE,SELECT ON SEQUENCE rockdev.discovery_result_generation,rockdev.discovery_scan_resolutions_id_seq TO rockdev_api;
 GRANT SELECT,INSERT ON rockdev.discovery_scan_resolutions TO rockdev_api;
 GRANT SELECT,INSERT,UPDATE ON rockdev.discovery_candidate_coverage TO rockdev_api;
 GRANT EXECUTE ON FUNCTION rockdev.discovery_evidence_generation(jsonb),rockdev.reconcile_discovery_candidate_coverage(public.geometry),
   rockdev.discovery_record_scan_resolution(),rockdev.discovery_record_policy_resolution(),rockdev.scanning_payload_compatible(jsonb,jsonb,jsonb) TO rockdev_api;
END IF; END $$;
