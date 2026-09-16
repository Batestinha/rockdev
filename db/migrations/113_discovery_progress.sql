-- Indexed display footprints, derived only from immutable source/job identities.
-- They never assert valid pixels or field observations and never change scheduling.
CREATE TABLE rockdev.discovery_scan_footprints (
  job_id uuid PRIMARY KEY REFERENCES rockdev.discovery_jobs(id),
  cell_key text NOT NULL, source_manifest_sha256 text NOT NULL,
  modality text NOT NULL CHECK(modality IN ('LIDAR','VISUAL')),
  geometry public.geometry(MultiPolygon,4326) NOT NULL
);
CREATE INDEX discovery_scan_footprint_geometry ON rockdev.discovery_scan_footprints USING gist(geometry);
CREATE INDEX discovery_scan_footprint_cell ON rockdev.discovery_scan_footprints(cell_key,job_id);
CREATE TABLE rockdev.discovery_acquisition_footprints (
  cell_id uuid PRIMARY KEY REFERENCES rockdev.national_acquisition_cells(id),
  geometry public.geometry(MultiPolygon,4326) NOT NULL
);
CREATE INDEX discovery_acquisition_footprint_geometry ON rockdev.discovery_acquisition_footprints USING gist(geometry);

CREATE FUNCTION rockdev.index_discovery_scan(j rockdev.discovery_jobs) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE s jsonb; b jsonb; crs integer; g public.geometry; source_geometry public.geometry; land public.geometry;
BEGIN
  IF j.kind<>'SCAN' THEN RETURN; END IF;
  s:=coalesce(j.payload->'terrain',j.payload->'imagery'); b:=s->'cell'->'bounds';
  IF s IS NULL OR jsonb_array_length(b)<>4 OR s->'source'->>'nativeCrs' NOT IN ('EPSG:3763','EPSG:5014','EPSG:5015','EPSG:5016') THEN RETURN; END IF;
  crs:=substring(s->'source'->>'nativeCrs' from 6)::integer;
  SELECT geography INTO source_geometry FROM rockdev.discovery_sources WHERE manifest_sha256=s->>'sourceManifestSha256';
  IF source_geometry IS NULL THEN RETURN; END IF;
  g:=public.ST_Intersection(public.ST_Transform(public.ST_MakeEnvelope((b->>0)::float,(b->>1)::float,(b->>2)::float,(b->>3)::float,crs),4326),source_geometry);
  -- Asset extents can contain nodata; the UI calls these processed source areas.
  SELECT public.ST_Intersection(g,public.ST_Transform(public.ST_UnaryUnion(public.ST_Collect(public.ST_MakeEnvelope(
    (a->'metricBounds'->>0)::float,(a->'metricBounds'->>1)::float,(a->'metricBounds'->>2)::float,(a->'metricBounds'->>3)::float,crs))),4326))
    INTO g FROM jsonb_array_elements(s->'source'->'assets') a;
  IF j.territory='MAINLAND' THEN
    SELECT boundary INTO land FROM rockdev.dgt_reviewed_mainland_boundaries ORDER BY reviewed_at DESC,id LIMIT 1;
    IF land IS NOT NULL THEN g:=public.ST_Intersection(g,land); END IF;
  END IF;
  g:=public.ST_Multi(public.ST_CollectionExtract(g,3));
  IF g IS NULL OR public.ST_IsEmpty(g) THEN RETURN; END IF;
  INSERT INTO rockdev.discovery_scan_footprints(job_id,cell_key,source_manifest_sha256,modality,geometry)
  VALUES(j.id,md5(jsonb_build_array(s->'source'->>'sourceId',crs,b)::text),s->>'sourceManifestSha256',
    CASE WHEN j.payload ? 'terrain' THEN 'LIDAR' ELSE 'VISUAL' END,g) ON CONFLICT DO NOTHING;
END $$;
CREATE FUNCTION rockdev.index_discovery_acquisition(c rockdev.national_acquisition_cells) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  INSERT INTO rockdev.discovery_acquisition_footprints(cell_id,geometry)
  SELECT c.id,public.ST_Multi(public.ST_CollectionExtract(public.ST_Intersection(
    public.ST_Transform(public.ST_MakeEnvelope(c.cell_x*8000,c.cell_y*8000,(c.cell_x+1)*8000,(c.cell_y+1)*8000,3763),4326),b.boundary),3))
  FROM rockdev.national_acquisition_plans p JOIN rockdev.dgt_reviewed_mainland_boundaries b ON b.id=p.boundary_id
  WHERE p.id=c.plan_id ON CONFLICT DO NOTHING;
END $$;
CREATE FUNCTION rockdev.discovery_footprint_trigger() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_TABLE_NAME='discovery_jobs' THEN PERFORM rockdev.index_discovery_scan(NEW);
  ELSE PERFORM rockdev.index_discovery_acquisition(NEW); END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER discovery_scan_footprint_insert AFTER INSERT ON rockdev.discovery_jobs
  FOR EACH ROW EXECUTE FUNCTION rockdev.discovery_footprint_trigger();
CREATE TRIGGER discovery_acquisition_footprint_insert AFTER INSERT ON rockdev.national_acquisition_cells
  FOR EACH ROW EXECUTE FUNCTION rockdev.discovery_footprint_trigger();

-- Backfill in bounded batches, preserving every existing job and receipt.
DO $$ DECLARE last_id uuid:='00000000-0000-0000-0000-000000000000'; j rockdev.discovery_jobs; n integer;
BEGIN LOOP n:=0;
  FOR j IN SELECT * FROM rockdev.discovery_jobs WHERE id>last_id AND kind='SCAN' ORDER BY id LIMIT 500 LOOP
    PERFORM rockdev.index_discovery_scan(j); last_id:=j.id; n:=n+1;
  END LOOP; EXIT WHEN n=0; END LOOP;
END $$;
DO $$ DECLARE last_id uuid:='00000000-0000-0000-0000-000000000000'; c rockdev.national_acquisition_cells; n integer;
BEGIN LOOP n:=0;
  FOR c IN SELECT * FROM rockdev.national_acquisition_cells WHERE id>last_id ORDER BY id LIMIT 500 LOOP
    PERFORM rockdev.index_discovery_acquisition(c); last_id:=c.id; n:=n+1;
  END LOOP; EXIT WHEN n=0; END LOOP;
END $$;

CREATE VIEW rockdev.discovery_scan_lifecycle WITH (security_invoker=true) AS
WITH latest AS (
  SELECT DISTINCT ON(f.cell_key,f.modality) f.*,j.state,j.lease_until,j.retry_after,j.failure_code,j.attempts,
    j.queued_at,j.completed_at,p.paused
  FROM rockdev.discovery_scan_footprints f JOIN rockdev.discovery_jobs j ON j.id=f.job_id
  JOIN rockdev.national_processing_control p USING(territory)
  WHERE j.state<>'CANCELLED'
  ORDER BY f.cell_key,f.modality,j.queued_at DESC,j.id DESC
)
SELECT l.*,old.completed_at last_completed_at,
  (l.state='RUNNING' AND l.lease_until>clock_timestamp() AND NOT l.paused) running,
  (l.state<>'COMPLETED' AND l.failure_code IS NOT NULL) retrying,
  (l.state<>'COMPLETED' AND old.completed_at IS NOT NULL) updating
FROM latest l LEFT JOIN LATERAL (
  SELECT j.completed_at FROM rockdev.discovery_scan_footprints f JOIN rockdev.discovery_jobs j ON j.id=f.job_id
  WHERE f.cell_key=l.cell_key AND f.modality=l.modality AND j.state='COMPLETED'
  ORDER BY j.queued_at DESC,j.completed_at DESC,j.id DESC LIMIT 1
) old ON true;

REVOKE ALL ON FUNCTION rockdev.index_discovery_scan(rockdev.discovery_jobs),
  rockdev.index_discovery_acquisition(rockdev.national_acquisition_cells),rockdev.discovery_footprint_trigger() FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
  GRANT SELECT,INSERT ON rockdev.discovery_scan_footprints,rockdev.discovery_acquisition_footprints TO rockdev_api;
  GRANT SELECT ON rockdev.discovery_scan_lifecycle TO rockdev_api;
  GRANT EXECUTE ON FUNCTION rockdev.index_discovery_scan(rockdev.discovery_jobs),
    rockdev.index_discovery_acquisition(rockdev.national_acquisition_cells),rockdev.discovery_footprint_trigger() TO rockdev_api;
END IF; END $$;
