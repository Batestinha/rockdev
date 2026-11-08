-- Preparing a scan cell inserts its policy resolution, and the trigger reconciles
-- candidate coverage for the cell. The reconcile checked payload compatibility
-- once per (candidate, resolution) pair. That check is a chain of SQL functions
-- with lookups, and it only reads the job's payload and the resolution, never
-- the candidate. Arrábida cells hold ~130 earlier candidates each, so a page of
-- 16 cells spent ~6 s on repeated identical checks, and pages of 32 hit the
-- 10 s preparation timeout and rolled back every other pass (2026-11-08,
-- rockdev-database at ~1 core). The check now runs once per (job, resolution)
-- and the result is joined back. Same rows, same filter (a NULL check still
-- drops the pair), same decisions.
CREATE OR REPLACE FUNCTION rockdev.reconcile_discovery_candidate_coverage(scope public.geometry) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,public AS $$
 WITH candidates AS MATERIALIZED (
   SELECT c.id,c.job_id,c.footprint,j.payload,rockdev.discovery_evidence_generation(j.payload) generation
   FROM rockdev.discovery_candidates c JOIN rockdev.discovery_jobs j ON j.id=c.job_id
   WHERE c.modality='LIDAR' AND j.state='COMPLETED' AND c.footprint && scope AND ST_Intersects(c.footprint,scope)
 ), overlapping AS MATERIALIZED (
   SELECT c.id candidate_id,c.job_id,s.id resolution_id FROM candidates c JOIN rockdev.discovery_scan_resolutions s
     ON s.generation>c.generation AND s.core && c.footprint AND ST_Intersects(s.core,c.footprint)
   WHERE rockdev.discovery_resolution_valid(s)
 ), compatibility AS MATERIALIZED (
   SELECT pair.job_id,pair.resolution_id,
     NOT (s.kind='POLICY' AND rockdev.scanning_payload_compatible(j.payload,s.provenance->'inputs',s.provenance->'mask')) keep
   FROM (SELECT DISTINCT job_id,resolution_id FROM overlapping) pair
   JOIN rockdev.discovery_jobs j ON j.id=pair.job_id
   JOIN rockdev.discovery_scan_resolutions s ON s.id=pair.resolution_id
 ), relevant AS MATERIALIZED (
   SELECT o.candidate_id,s.* FROM overlapping o
   JOIN compatibility k ON k.job_id=o.job_id AND k.resolution_id=o.resolution_id AND k.keep
   JOIN rockdev.discovery_scan_resolutions s ON s.id=o.resolution_id
 ), decisions AS (
   SELECT c.id,r.generation,r.ids,CASE WHEN policy.excluded THEN 'EXCLUDED'
     WHEN ST_CoveredBy(c.footprint,r.assessed) THEN 'REPLACED' ELSE 'STALE' END state
   FROM candidates c
   CROSS JOIN LATERAL (
     SELECT max(s.generation) generation,array_agg(s.id ORDER BY s.id) ids,ST_UnaryUnion(ST_Collect(s.assessed)) assessed
     FROM relevant s WHERE s.candidate_id=c.id
   ) r
   CROSS JOIN LATERAL (
     SELECT coalesce(bool_or(ST_Area(ST_Intersection(latest.excluded,c.footprint))>0),false) excluded
     FROM (SELECT DISTINCT ON(s.native_crs,s.cell_x,s.cell_y) s.excluded FROM relevant s WHERE s.candidate_id=c.id
       ORDER BY s.native_crs,s.cell_x,s.cell_y,s.generation DESC,s.id DESC) latest
   ) policy WHERE r.generation IS NOT NULL
 ), cleared AS (
   DELETE FROM rockdev.discovery_candidate_coverage old USING candidates c
   WHERE old.candidate_id=c.id AND NOT EXISTS(SELECT 1 FROM decisions d WHERE d.id=c.id)
 ) INSERT INTO rockdev.discovery_candidate_coverage(candidate_id,state,generation,resolution_ids)
 SELECT id,state,generation,ids FROM decisions
 ON CONFLICT(candidate_id) DO UPDATE SET state=excluded.state,generation=excluded.generation,
   resolution_ids=excluded.resolution_ids,updated_at=clock_timestamp()
$$;
