-- Context admission must not fetch every candidate's geometry/JSON, or probe
-- the assessment heap once per object. Keep the national identity calculation
-- narrow; only the worker's bounded missing batch loads the evidence bodies.
CREATE INDEX discovery_context_epoch_admission
  ON rockdev.discovery_context_assessments(context_epoch,candidate_id)
  INCLUDE(observation_id);

CREATE VIEW rockdev.discovery_context_target_ids WITH (security_invoker=true) AS
WITH active AS (
  SELECT DISTINCT ON(modality) modality,model_sha256 FROM rockdev.discovery_model_activations
  ORDER BY modality,created_at DESC,id DESC
), scans AS (
  SELECT id,queued_at,completed_at,
    payload->'terrain'->'source'->>'sourceId' source_id,
    payload->'terrain'->'source'->>'nativeCrs' native_crs,
    payload->'terrain'->'cell'->'bounds' cell,
    payload->'models'->'lidar'->>'sha256' model_sha256
  FROM rockdev.discovery_jobs WHERE kind='SCAN' AND state='COMPLETED' AND payload ? 'terrain'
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
  SELECT c.id,c.object_id,c.modality,c.engine,c.source_id,c.created_at,c.score
  FROM human_objects h JOIN rockdev.discovery_candidates c ON c.object_id=h.object_id
  JOIN rockdev.discovery_jobs j ON j.id=c.job_id
  WHERE c.modality='LIDAR' AND j.state='COMPLETED'
    AND NOT EXISTS(SELECT 1 FROM current_candidates n WHERE n.object_id=c.object_id)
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

GRANT SELECT ON rockdev.discovery_context_target_ids TO rockdev_api;
