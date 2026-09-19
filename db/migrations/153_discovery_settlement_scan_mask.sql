-- A settlement is a mapped landuse footprint, never a buffer around a name.
ALTER TABLE rockdev.discovery_exclusion_features DROP CONSTRAINT discovery_exclusion_features_kind_check;
ALTER TABLE rockdev.discovery_exclusion_features ADD CONSTRAINT discovery_exclusion_features_kind_check
  CHECK(kind IN ('BUILDING','PAVED_AREA','ROAD_SURFACE','ARTIFICIAL_STRUCTURE','SETTLEMENT'));
ALTER TABLE rockdev.geographic_import_exclusions DROP CONSTRAINT discovery_exclusion_features_kind_check;
ALTER TABLE rockdev.geographic_import_exclusions ADD CONSTRAINT geographic_import_exclusions_kind_check
  CHECK(kind IN ('BUILDING','PAVED_AREA','ROAD_SURFACE','ARTIFICIAL_STRUCTURE','SETTLEMENT'));
CREATE TABLE rockdev.discovery_settlement_rescans (
  snapshot_id text NOT NULL REFERENCES rockdev.geographic_search_snapshots(snapshot_id),
  source_sha256 text NOT NULL REFERENCES rockdev.discovery_sources(manifest_sha256),
  scheduled_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(snapshot_id,source_sha256)
);
REVOKE ALL ON rockdev.discovery_settlement_rescans FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
  GRANT SELECT,INSERT ON rockdev.discovery_settlement_rescans TO rockdev_api;
END IF;END $$;

-- Re-evaluate queued work whenever the published OSM snapshot changes. The
-- earlier geology gate remains authoritative for non-settlement decisions.
ALTER FUNCTION rockdev.discovery_scan_gate(jsonb,text) RENAME TO discovery_geology_scan_gate;
CREATE OR REPLACE FUNCTION rockdev.discovery_scan_gate_key() RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT md5(concat('mapped-settlement-v1:',(SELECT max(epoch) FROM rockdev.discovery_context_epochs),':',
    (SELECT id FROM rockdev.dgt_reviewed_mainland_boundaries ORDER BY reviewed_at DESC,id LIMIT 1),':',
    (SELECT snapshot_id FROM rockdev.geographic_search_snapshots WHERE active LIMIT 1)))
$$;
CREATE FUNCTION rockdev.discovery_scan_gate(payload jsonb,territory text) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
DECLARE preparation jsonb; b jsonb; g public.geometry; matched boolean; geology jsonb;
BEGIN
  geology:=rockdev.discovery_geology_scan_gate(payload,territory);
  IF geology->>'decision'='SKIP' THEN RETURN geology; END IF;
  FOR preparation IN SELECT value FROM jsonb_each(payload) WHERE key IN ('terrain','imagery') LOOP
    b:=preparation->'cell'->'bounds';
    g:=public.ST_Transform(public.ST_MakeEnvelope((b->>0)::float,(b->>1)::float,(b->>2)::float,(b->>3)::float,
      substring(preparation->'source'->>'nativeCrs' from 6)::integer),4326);
    SELECT coalesce(public.ST_Covers(public.ST_UnaryUnion(public.ST_Collect(f.geometry)),g),false) INTO matched
      FROM rockdev.discovery_exclusion_features f JOIN rockdev.geographic_search_snapshots s USING(snapshot_id)
      WHERE s.active AND f.kind='SETTLEMENT' AND f.properties->>'verifiedFootprint'='true' AND public.ST_Intersects(f.geometry,g);
    IF NOT matched THEN RETURN geology; END IF;
  END LOOP;
  RETURN jsonb_build_object('policy','mapped-settlement-v1','decision','SKIP','reason','MAPPED_SETTLEMENT_CELL',
    'snapshotId',(SELECT snapshot_id FROM rockdev.geographic_search_snapshots WHERE active LIMIT 1));
END $$;

-- Recheck waiting work. Completed receipts remain immutable; older candidates
-- are reassessed through the effective candidate read below.
DO $$ DECLARE last_id uuid:='00000000-0000-0000-0000-000000000000'; j record; n integer;
BEGIN LOOP n:=0;
  FOR j IN SELECT id FROM rockdev.discovery_jobs WHERE id>last_id AND kind='SCAN'
    AND state IN ('QUEUED','RUNNING') AND (lease_until IS NULL OR lease_until<clock_timestamp()) ORDER BY id LIMIT 100 LOOP
    UPDATE rockdev.discovery_jobs SET state='QUEUED' WHERE id=j.id;last_id:=j.id;n:=n+1;
  END LOOP;EXIT WHEN n=0;END LOOP;
END $$;

-- Historic unreviewed candidates over new mapped settlement footprints do not
-- keep appearing as valid finds after the source snapshot is replaced.
ALTER FUNCTION rockdev.discovery_effective_candidate_read(uuid[]) RENAME TO discovery_effective_candidate_read_prior;
CREATE FUNCTION rockdev.discovery_effective_candidate_read(p_object_ids uuid[] DEFAULT NULL)
RETURNS TABLE(id uuid,object_id uuid,job_id uuid,kind text,modality text,engine text,source_id text,source_sha256 text,
  location public.geometry,footprint public.geometry,created_at timestamptz,payload jsonb,score double precision,
  modalities text[],presence text,revision integer,geology jsonb,geological_gate jsonb,exclusion_reasons jsonb,excluded boolean)
LANGUAGE sql STABLE SECURITY INVOKER SET jit=off AS $read$
  SELECT candidate.id,candidate.object_id,candidate.job_id,candidate.kind,candidate.modality,candidate.engine,candidate.source_id,
    candidate.source_sha256,candidate.location,candidate.footprint,candidate.created_at,candidate.payload,candidate.score,
    candidate.modalities,candidate.presence,candidate.revision,candidate.geology,candidate.geological_gate,
    candidate.exclusion_reasons||CASE WHEN settled.feature_id IS NOT NULL AND candidate.presence IS DISTINCT FROM 'PRESENT'
      THEN jsonb_build_array('MAPPED_SETTLEMENT:'||settled.snapshot_id||':'||settled.feature_id) ELSE '[]'::jsonb END,
    candidate.excluded OR (settled.feature_id IS NOT NULL AND candidate.presence IS DISTINCT FROM 'PRESENT')
  FROM rockdev.discovery_effective_candidate_read_prior(p_object_ids) candidate
  LEFT JOIN LATERAL (
    SELECT f.snapshot_id,f.feature_id FROM rockdev.discovery_exclusion_features f
      JOIN rockdev.geographic_search_snapshots snapshot USING(snapshot_id)
    WHERE snapshot.active AND f.kind='SETTLEMENT' AND f.properties->>'verifiedFootprint'='true'
      AND public.ST_Covers(f.geometry,candidate.location) LIMIT 1
  ) settled ON true
$read$;
CREATE OR REPLACE VIEW rockdev.discovery_effective_candidates WITH (security_invoker=true) AS
SELECT id,object_id,job_id,kind,modality,engine,source_id,source_sha256,
  location::public.geometry(Point,4326),footprint::public.geometry(Polygon,4326),created_at,payload,score,
  modalities,presence,revision,geology,geological_gate,exclusion_reasons,excluded
FROM rockdev.discovery_effective_candidate_read(NULL);
REVOKE ALL ON FUNCTION rockdev.discovery_geology_scan_gate(jsonb,text),rockdev.discovery_scan_gate(jsonb,text),
  rockdev.discovery_effective_candidate_read_prior(uuid[]),rockdev.discovery_effective_candidate_read(uuid[]) FROM PUBLIC;
DO $$ DECLARE reader text; BEGIN
  FOREACH reader IN ARRAY ARRAY['rockdev_api','rockdev_map_pack_worker','rockdev_operator','rockdev_mergin_worker'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=reader) THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION rockdev.discovery_effective_candidate_read_prior(uuid[]),rockdev.discovery_effective_candidate_read(uuid[]) TO %I',reader);
    END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT EXECUTE ON FUNCTION rockdev.discovery_geology_scan_gate(jsonb,text),rockdev.discovery_scan_gate(jsonb,text) TO rockdev_api;
  END IF;
END $$;
