-- Native point results participate in the current completed scan before any human review.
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
), latest_scans AS (
  SELECT DISTINCT ON(modality,source_id,native_crs,cell) id,modality,source_id
  FROM scans WHERE source_id IS NOT NULL AND native_crs IS NOT NULL AND cell IS NOT NULL
  -- Request order prevents a delayed older scan from restoring an old policy.
  ORDER BY modality,source_id,native_crs,cell,queued_at DESC,completed_at DESC,id DESC
), current_candidates AS MATERIALIZED (
  SELECT c.id,c.object_id FROM rockdev.discovery_candidates c JOIN rockdev.discovery_jobs j ON j.id=c.job_id
  JOIN latest_scans scan ON scan.id=c.job_id AND scan.modality=c.modality AND scan.source_id=c.source_id
  LEFT JOIN active a ON a.modality=c.modality
  WHERE c.modality='LIDAR' AND (c.engine IN ('GEOMETRY','POINT_CLOUD_V1')
    OR (c.engine='TERRAIN_FCN' AND j.payload->'models'->'lidar'->>'sha256'=a.model_sha256))
), human_objects AS (
  SELECT object_id FROM rockdev.discovery_observations
  UNION SELECT object_id FROM rockdev.discovery_reviewed_objects
  UNION SELECT o.id FROM rockdev.discovery_objects o JOIN rockdev.boulders b ON b.id=o.boulder_id WHERE b.tombstoned_at IS NULL
  UNION SELECT link.object_id FROM rockdev.discovery_boulder_links link JOIN rockdev.boulders b ON b.id=link.boulder_id WHERE b.tombstoned_at IS NULL
), retained AS (
  SELECT * FROM current_candidates
  UNION ALL
  -- Human-reviewed objects survive a detector miss or model change. Historical
  -- inference is only a fallback when that object has no current scan evidence;
  -- it neither invents absence nor contributes obsolete scores to a new result.
  SELECT c.id,c.object_id FROM rockdev.discovery_candidates c JOIN rockdev.discovery_jobs j ON j.id=c.job_id
  JOIN human_objects h ON h.object_id=c.object_id
  WHERE c.modality='LIDAR' AND j.state='COMPLETED' AND NOT EXISTS(SELECT 1 FROM current_candidates n WHERE n.object_id=c.object_id)
), chosen AS (
  SELECT DISTINCT ON(c.object_id,c.modality,c.engine,c.source_id) c.id
  FROM retained r JOIN rockdev.discovery_candidates c ON c.id=r.id
  ORDER BY c.object_id,c.modality,c.engine,c.source_id,c.created_at DESC,c.id DESC
)
SELECT c.* FROM chosen s JOIN rockdev.discovery_candidates c ON c.id=s.id
WHERE c.modality='LIDAR' AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_candidate_removals removed WHERE removed.object_id=c.object_id);

CREATE OR REPLACE FUNCTION rockdev.discovery_current_evidence_read(p_object_ids uuid[])
RETURNS SETOF rockdev.discovery_candidates
LANGUAGE sql STABLE STRICT SECURITY INVOKER SET jit=off AS $read$
WITH active AS (
  SELECT DISTINCT ON(modality) modality,model_sha256 FROM rockdev.discovery_model_activations
  ORDER BY modality,created_at DESC,id DESC
), scans AS (
  SELECT id,queued_at,completed_at,'LIDAR'::text modality,
    payload->'terrain'->'source'->>'sourceId' source_id,
    payload->'terrain'->'source'->>'nativeCrs' native_crs,
    payload->'terrain'->'cell'->'bounds' cell
  FROM rockdev.discovery_jobs WHERE kind='SCAN' AND state='COMPLETED' AND payload ? 'terrain'
), latest_scans AS (
  SELECT DISTINCT ON(modality,source_id,native_crs,cell) id,modality,source_id
  FROM scans WHERE source_id IS NOT NULL AND native_crs IS NOT NULL AND cell IS NOT NULL
  ORDER BY modality,source_id,native_crs,cell,queued_at DESC,completed_at DESC,id DESC
), current_candidates AS MATERIALIZED (
  SELECT c.id,c.object_id FROM rockdev.discovery_candidates c
  JOIN rockdev.discovery_jobs j ON j.id=c.job_id
  JOIN latest_scans scan ON scan.id=c.job_id AND scan.modality=c.modality AND scan.source_id=c.source_id
  LEFT JOIN active a ON a.modality=c.modality
  WHERE c.object_id=ANY(p_object_ids) AND c.modality='LIDAR' AND (c.engine IN ('GEOMETRY','POINT_CLOUD_V1')
    OR (c.engine='TERRAIN_FCN' AND j.payload->'models'->'lidar'->>'sha256'=a.model_sha256))
), human_objects AS (
  SELECT object_id FROM rockdev.discovery_observations WHERE object_id=ANY(p_object_ids)
  UNION SELECT object_id FROM rockdev.discovery_reviewed_objects WHERE object_id=ANY(p_object_ids)
  UNION SELECT o.id FROM rockdev.discovery_objects o JOIN rockdev.boulders b ON b.id=o.boulder_id
    WHERE o.id=ANY(p_object_ids) AND b.tombstoned_at IS NULL
  UNION SELECT link.object_id FROM rockdev.discovery_boulder_links link JOIN rockdev.boulders b ON b.id=link.boulder_id
    WHERE link.object_id=ANY(p_object_ids) AND b.tombstoned_at IS NULL
), retained AS (
  SELECT * FROM current_candidates
  UNION ALL
  SELECT c.id,c.object_id FROM rockdev.discovery_candidates c
  JOIN rockdev.discovery_jobs j ON j.id=c.job_id
  JOIN human_objects h ON h.object_id=c.object_id
  WHERE c.object_id=ANY(p_object_ids) AND j.state='COMPLETED'
    AND NOT EXISTS(SELECT 1 FROM current_candidates n WHERE n.object_id=c.object_id)
), chosen AS (
  SELECT DISTINCT ON(c.object_id,c.modality,c.engine,c.source_id) c.id
  FROM retained r JOIN rockdev.discovery_candidates c ON c.id=r.id
  ORDER BY c.object_id,c.modality,c.engine,c.source_id,c.created_at DESC,c.id DESC
)
SELECT c.* FROM chosen selected JOIN rockdev.discovery_candidates c ON c.id=selected.id
WHERE c.modality='LIDAR' AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_candidate_removals removed WHERE removed.object_id=c.object_id);
$read$;
