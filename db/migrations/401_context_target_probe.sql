-- Discovery context admission probe (2026-11-10). The heavy-work probe asks whether any context
-- target lacks an assessment for the current epoch, and paid ~300 ms per tick for this view:
-- - the human-object branch hashed every LIDAR candidate (116k rows, ~13k pages read) for ~500
--   human objects, because the planner estimated 84k human objects; it now looks each object's
--   candidates up through discovery_candidate_object, with a hashed NOT IN against the current
--   candidates (object_id is NOT NULL, so NOT IN is exactly the previous NOT EXISTS);
-- - each completed scan's payload was decompressed once per extracted key; terrain is now taken once.
-- Same columns, same rows: on live data both definitions return the same 41,264 rows (EXCEPT ALL
-- empty both ways); the probe takes ~200 ms instead of ~300 ms.
CREATE OR REPLACE VIEW rockdev.discovery_context_target_ids WITH (security_invoker=true) AS
WITH active AS (
  SELECT DISTINCT ON(modality) modality,model_sha256 FROM rockdev.discovery_model_activations
  ORDER BY modality,created_at DESC,id DESC
), scans AS (
  -- Decompress each job payload once for terrain, not once per extracted key (2026-11-10).
  SELECT id,queued_at,completed_at,
    terrain->'source'->>'sourceId' source_id,
    terrain->'source'->>'nativeCrs' native_crs,
    terrain->'cell'->'bounds' cell,
    model_sha256
  FROM (SELECT id,queued_at,completed_at,payload->'terrain' terrain,payload->'models'->'lidar'->>'sha256' model_sha256
    FROM rockdev.discovery_jobs WHERE kind='SCAN' AND state='COMPLETED' OFFSET 0) job
  WHERE terrain IS NOT NULL
), latest_scans AS (
  SELECT DISTINCT ON(source_id,native_crs,cell) id,source_id,model_sha256
  FROM scans WHERE source_id IS NOT NULL AND native_crs IS NOT NULL AND cell IS NOT NULL
  ORDER BY source_id,native_crs,cell,queued_at DESC,completed_at DESC,id DESC
), current_candidates AS MATERIALIZED (
  SELECT c.id,c.object_id,c.modality,c.engine,c.source_id,c.created_at,c.score
  FROM latest_scans scan JOIN rockdev.discovery_candidates c ON c.job_id=scan.id AND c.source_id=scan.source_id
  LEFT JOIN active a ON a.modality=c.modality
  WHERE c.modality='LIDAR' AND (c.engine='GEOMETRY'
    OR (c.engine='TERRAIN_FCN' AND scan.model_sha256=a.model_sha256))
), human_objects AS MATERIALIZED (
  SELECT object_id FROM rockdev.discovery_observations
  UNION SELECT object_id FROM rockdev.discovery_reviewed_objects
  UNION SELECT o.id FROM rockdev.discovery_objects o JOIN rockdev.boulders b ON b.id=o.boulder_id WHERE b.tombstoned_at IS NULL
  UNION SELECT link.object_id FROM rockdev.discovery_boulder_links link JOIN rockdev.boulders b ON b.id=link.boulder_id WHERE b.tombstoned_at IS NULL
), retained AS (
  SELECT * FROM current_candidates
  UNION ALL
  -- A few hundred human objects: look their candidates up by object, never hash every candidate.
  SELECT c.id,c.object_id,c.modality,c.engine,c.source_id,c.created_at,c.score
  FROM human_objects h CROSS JOIN LATERAL (
    SELECT c.id,c.object_id,c.modality,c.engine,c.source_id,c.created_at,c.score
    FROM rockdev.discovery_candidates c JOIN rockdev.discovery_jobs j ON j.id=c.job_id
    WHERE c.object_id=h.object_id AND c.modality='LIDAR' AND j.state='COMPLETED' OFFSET 0) c
  -- object_id is NOT NULL, so NOT IN is NOT EXISTS here, and it stays a hashed lookup.
  WHERE h.object_id NOT IN (SELECT object_id FROM current_candidates)
), chosen AS (
  -- Preserve both tie-breaks from current_evidence + context_targets: a
  -- per-source tie is resolved by id, before the cross-source score tie-break.
  SELECT DISTINCT ON(object_id,modality,engine,source_id) * FROM retained
  ORDER BY object_id,modality,engine,source_id,created_at DESC,id DESC
), selected AS (
  SELECT DISTINCT ON(object_id) id,object_id FROM chosen
  ORDER BY object_id,(engine='GEOMETRY') DESC,created_at DESC,score DESC,id DESC
)
SELECT c.id candidate_id,c.object_id,o.id observation_id,
  (SELECT epoch FROM rockdev.discovery_context_epochs ORDER BY epoch DESC LIMIT 1) context_epoch
FROM selected c LEFT JOIN rockdev.discovery_effective_observations o ON o.object_id=c.object_id
WHERE NOT EXISTS(SELECT 1 FROM rockdev.discovery_candidate_removals removed WHERE removed.object_id=c.object_id);
