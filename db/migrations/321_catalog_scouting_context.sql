-- Disposable projection of the public HTTP feed. No private credentials or
-- source facts enter this cache. A missing/expired cache never blocks scanning.
CREATE TABLE rockdev.catalog_scouting_context_cache (
 reference_key text PRIMARY KEY,
 reference jsonb NOT NULL,
 kind text NOT NULL CHECK(kind IN('FEATURE_POSITION','BOULDER_AREA')),
 geometry geometry(Geometry,4326) NOT NULL,
 through_sequence bigint NOT NULL,
 read_at timestamptz NOT NULL,
 expires_at timestamptz NOT NULL
);
CREATE INDEX catalog_scouting_context_geometry ON rockdev.catalog_scouting_context_cache USING gist(geometry);
CREATE TABLE rockdev.catalog_scouting_job_context (
 job_id uuid PRIMARY KEY REFERENCES rockdev.discovery_jobs(id),
 decision jsonb NOT NULL,recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER catalog_scouting_context_immutable BEFORE UPDATE OR DELETE ON rockdev.catalog_scouting_job_context
 FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER catalog_scouting_context_no_truncate BEFORE TRUNCATE ON rockdev.catalog_scouting_job_context
 FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE FUNCTION rockdev.catalog_scouting_job_priority(j rockdev.discovery_jobs) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT coalesce((SELECT decision FROM rockdev.catalog_scouting_job_context WHERE job_id=j.id),
  (SELECT jsonb_build_object('score',CASE WHEN count(*)>0 THEN 1 ELSE 0 END,
    'purpose','SCOUTING_PRIORITY_ONLY','qualificationLabel',false,
    'references',coalesce(jsonb_agg(q.reference ORDER BY q.reference_key),'[]'),
    'through',max(q.through_sequence),'readAt',max(q.read_at)) FROM (
    SELECT c.* FROM rockdev.catalog_scouting_context_cache c
    WHERE j.kind='SCAN' AND c.expires_at>clock_timestamp() AND ST_Intersects(c.geometry,
     ST_Transform(ST_MakeEnvelope((j.payload#>>'{terrain,cell,bounds,0}')::float,
      (j.payload#>>'{terrain,cell,bounds,1}')::float,(j.payload#>>'{terrain,cell,bounds,2}')::float,
      (j.payload#>>'{terrain,cell,bounds,3}')::float,substring(j.payload#>>'{terrain,source,nativeCrs}' from 6)::int),4326))
    ORDER BY c.reference_key LIMIT 100) q))
$$;
REVOKE ALL ON FUNCTION rockdev.catalog_scouting_job_priority(rockdev.discovery_jobs) FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
  GRANT SELECT,INSERT,DELETE ON rockdev.catalog_scouting_context_cache TO rockdev_api;
  GRANT SELECT,INSERT ON rockdev.catalog_scouting_job_context TO rockdev_api;
  GRANT EXECUTE ON FUNCTION rockdev.catalog_scouting_job_priority(rockdev.discovery_jobs) TO rockdev_api;
 END IF;
END $$;
