-- A completed replacement owns the entire scanned cell, including objects it
-- no longer proposes. In-progress/checkpointed work cannot replace a completed
-- result. Retained raw candidates, receipts and human observations never change.
CREATE INDEX discovery_completed_terrain_cell ON rockdev.discovery_jobs(
  (payload->'terrain'->'source'->>'sourceId'),(payload->'terrain'->'source'->>'nativeCrs'),
  (payload->'terrain'->'cell'->'bounds'),queued_at DESC,completed_at DESC,id DESC)
  WHERE kind='SCAN' AND state='COMPLETED' AND payload ? 'terrain';
CREATE INDEX discovery_completed_imagery_cell ON rockdev.discovery_jobs(
  (payload->'imagery'->'source'->>'sourceId'),(payload->'imagery'->'source'->>'nativeCrs'),
  (payload->'imagery'->'cell'->'bounds'),queued_at DESC,completed_at DESC,id DESC)
  WHERE kind='SCAN' AND state='COMPLETED' AND payload ? 'imagery';

CREATE OR REPLACE VIEW rockdev.discovery_current_evidence WITH (security_invoker=true) AS
WITH active AS (
  SELECT DISTINCT ON(modality) modality,model_sha256 FROM rockdev.discovery_model_activations
  ORDER BY modality,created_at DESC,id DESC
), scans AS (
  SELECT id,queued_at,completed_at,'LIDAR'::text modality,
    payload->'terrain'->'source'->>'sourceId' source_id,
    payload->'terrain'->'source'->>'nativeCrs' native_crs,
    payload->'terrain'->'cell'->'bounds' cell
  FROM rockdev.discovery_jobs WHERE kind='SCAN' AND state='COMPLETED' AND payload ? 'terrain'
  UNION ALL
  SELECT id,queued_at,completed_at,'VISUAL'::text modality,
    payload->'imagery'->'source'->>'sourceId',payload->'imagery'->'source'->>'nativeCrs',
    payload->'imagery'->'cell'->'bounds'
  FROM rockdev.discovery_jobs WHERE kind='SCAN' AND state='COMPLETED' AND payload ? 'imagery'
), latest_scans AS (
  SELECT DISTINCT ON(modality,source_id,native_crs,cell) id,modality,source_id
  FROM scans WHERE source_id IS NOT NULL AND native_crs IS NOT NULL AND cell IS NOT NULL
  -- Request order prevents a delayed older scan from restoring an old policy.
  ORDER BY modality,source_id,native_crs,cell,queued_at DESC,completed_at DESC,id DESC
), current_candidates AS MATERIALIZED (
  SELECT c.* FROM rockdev.discovery_candidates c JOIN rockdev.discovery_jobs j ON j.id=c.job_id
  JOIN latest_scans scan ON scan.id=c.job_id AND scan.modality=c.modality AND scan.source_id=c.source_id
  LEFT JOIN active a ON a.modality=c.modality
  WHERE c.engine='GEOMETRY'
    OR (c.engine='OWL_VIT' AND a.model_sha256 IS NULL)
    OR (c.engine='TERRAIN_FCN' AND j.payload->'models'->'lidar'->>'sha256'=a.model_sha256)
    OR (c.engine='VISUAL_DETECTOR' AND j.payload->'models'->'visual'->>'sha256'=a.model_sha256)
), human_objects AS (
  SELECT object_id FROM rockdev.discovery_observations
  UNION SELECT o.id FROM rockdev.discovery_objects o JOIN rockdev.boulders b ON b.id=o.boulder_id WHERE b.tombstoned_at IS NULL
  UNION SELECT link.object_id FROM rockdev.discovery_boulder_links link JOIN rockdev.boulders b ON b.id=link.boulder_id WHERE b.tombstoned_at IS NULL
), retained AS (
  SELECT * FROM current_candidates
  UNION ALL
  -- Human-reviewed objects survive a detector miss or model change. Historical
  -- inference is only a fallback when that object has no current scan evidence;
  -- it neither invents absence nor contributes obsolete scores to a new result.
  SELECT c.* FROM rockdev.discovery_candidates c JOIN rockdev.discovery_jobs j ON j.id=c.job_id
  JOIN human_objects h ON h.object_id=c.object_id
  WHERE j.state='COMPLETED' AND NOT EXISTS(SELECT 1 FROM current_candidates n WHERE n.object_id=c.object_id)
)
SELECT DISTINCT ON(c.object_id,c.modality,c.engine,c.source_id) c.* FROM retained c
ORDER BY c.object_id,c.modality,c.engine,c.source_id,c.created_at DESC,c.id DESC;

-- Reassess current candidates under the corrected artificial-surface policy.
-- The normal bounded context worker publishes new immutable assessments.
INSERT INTO rockdev.discovery_context_epochs(source_kind,detail)
VALUES('BOOTSTRAP','{"reason":"Artificial surface union and object-anchor coverage; completed cell supersession","policy":"discovery-context-v5.5"}');
