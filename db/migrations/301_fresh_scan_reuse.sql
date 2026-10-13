-- A result generation orders immutable evidence; it is not a reason to repeat
-- a fresh selection. Resolve the request's intent from its retained batch link,
-- including batches created before this migration. Unknown/standalone requests
-- retain the stricter generation identity used by explicit maintenance scans.
CREATE INDEX scanning_manual_batch_result_generation ON rockdev.scanning_manual_batches
 ((inputs#>>'{configuration,resultGeneration}'))
 WHERE inputs#>>'{configuration,coverageVersion}'='native-point-coverage-v1';

CREATE FUNCTION rockdev.scanning_inputs_allow_reuse(inputs jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT coalesce($1#>>'{configuration,coverageVersion}'='native-point-coverage-v1',false)
 AND EXISTS(
   SELECT 1 FROM rockdev.scanning_manual_batches b
   JOIN rockdev.scanning_selection_batches link ON link.batch_id=b.id
   JOIN rockdev.scanning_selections selected ON selected.id=link.selection_id
   WHERE b.inputs#>>'{configuration,coverageVersion}'='native-point-coverage-v1'
     AND b.inputs#>>'{configuration,resultGeneration}'=$1#>>'{configuration,resultGeneration}'
     AND b.inputs=$1 AND selected.kind='FRESH')
$$;

ALTER FUNCTION rockdev.scanning_payload_compatible(jsonb,jsonb,jsonb) RENAME TO scanning_payload_compatible_v300;
CREATE FUNCTION rockdev.scanning_payload_compatible(payload jsonb,inputs jsonb,mask jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT CASE WHEN rockdev.scanning_inputs_allow_reuse(inputs) THEN
   rockdev.discovery_evidence_generation(payload)>0
   AND payload#>>'{configuration,scannerRevision}' IS NOT NULL
   AND payload#>>'{configuration,scannerRevision}'=inputs#>>'{configuration,scannerRevision}'
   AND rockdev.scanning_payload_compatible_v289(payload,inputs#-'{configuration,resultGeneration}',mask)
 ELSE rockdev.scanning_payload_compatible_v300(payload,inputs,mask) END
$$;

-- Reusing a current result must not mark its candidates stale merely because a
-- later fresh selection froze the same policy. Changed masks and actual scan
-- attempts still supersede evidence through the existing geographic rules.
CREATE OR REPLACE FUNCTION rockdev.reconcile_discovery_candidate_coverage(scope public.geometry) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,public AS $$
 WITH candidates AS MATERIALIZED (
   SELECT c.id,c.footprint,j.payload,rockdev.discovery_evidence_generation(j.payload) generation
   FROM rockdev.discovery_candidates c JOIN rockdev.discovery_jobs j ON j.id=c.job_id
   WHERE c.modality='LIDAR' AND j.state='COMPLETED' AND c.footprint && scope AND ST_Intersects(c.footprint,scope)
 ), relevant AS MATERIALIZED (
   SELECT c.id candidate_id,s.* FROM candidates c JOIN rockdev.discovery_scan_resolutions s
     ON s.generation>c.generation AND s.core && c.footprint AND ST_Intersects(s.core,c.footprint)
   WHERE NOT (s.kind='POLICY' AND rockdev.scanning_payload_compatible(c.payload,s.provenance->'inputs',s.provenance->'mask'))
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

-- Replay outstanding projections; leave requests, queue order, completed scans,
-- receipts, masks and source snapshots unchanged.
INSERT INTO rockdev.scanning_dirty_cells(cell_x,cell_y)
 SELECT DISTINCT m.cell_x,m.cell_y FROM rockdev.scanning_manual_cells m
 JOIN rockdev.scanning_selection_batches link ON link.batch_id=m.request_id AND link.active
 JOIN rockdev.scanning_selections selected ON selected.id=link.selection_id
 WHERE selected.kind='FRESH' AND selected.state IN ('QUEUED','PAUSED') AND m.state IN ('PENDING','BLOCKED')
 ON CONFLICT(cell_x,cell_y) DO UPDATE SET changed_at=clock_timestamp();

-- Only the rebuildable stale projection can change; immutable evidence remains.
DO $$ DECLARE candidate record; BEGIN
 FOR candidate IN SELECT c.footprint FROM rockdev.discovery_candidate_coverage p
   JOIN rockdev.discovery_candidates c ON c.id=p.candidate_id WHERE p.state='STALE' LOOP
   PERFORM rockdev.reconcile_discovery_candidate_coverage(candidate.footprint);
 END LOOP;
END $$;

REVOKE ALL ON FUNCTION rockdev.scanning_inputs_allow_reuse(jsonb),rockdev.scanning_payload_compatible(jsonb,jsonb,jsonb) FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
 GRANT EXECUTE ON FUNCTION rockdev.scanning_inputs_allow_reuse(jsonb),rockdev.scanning_payload_compatible(jsonb,jsonb,jsonb) TO rockdev_api;
 GRANT DELETE ON rockdev.discovery_candidate_coverage TO rockdev_api;
END IF; END $$;
