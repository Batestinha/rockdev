-- The map index fuses each object's evidence in chunks of 300 (discovery_effective_candidate_read(ids)). That chain is SQL
-- functions that are never inlined (SET jit=off), so each body is planned without its argument's value, and this function's
-- "p_object_ids IS NULL OR object_id=ANY(p_object_ids)" could not use an index there: every chunk scanned the whole candidate
-- table (11-21: ~143 full scans, ~3.0M blocks, after each api restart and every 6 h). Each filter is now two branches; the
-- NULL branch is the national read as before, and the per-object branch reads by discovery_candidate_object. Same rows.
CREATE OR REPLACE FUNCTION rockdev.discovery_import_evidence_read(p_object_ids uuid[])
RETURNS SETOF rockdev.discovery_candidates LANGUAGE sql STABLE CALLED ON NULL INPUT SECURITY INVOKER AS $read$
WITH active AS (
  SELECT DISTINCT ON(a.pipeline) a.pipeline,a.snapshot_id FROM rockdev.candidate_import_activations a
  JOIN rockdev.candidate_pipelines p ON p.key=a.pipeline AND p.enabled ORDER BY a.pipeline,a.id DESC
), current_rows AS (
  -- Two branches, never "p_object_ids IS NULL OR object_id=ANY(p_object_ids)": nested in another SQL function this body is
  -- planned without its argument, and that OR cannot use an index, so every per-object read scanned the whole table (11-21).
  SELECT c.* FROM rockdev.discovery_candidates c JOIN active a ON a.snapshot_id=c.import_snapshot_id AND a.pipeline=c.pipeline
  WHERE p_object_ids IS NULL
  UNION ALL
  SELECT c.* FROM rockdev.discovery_candidates c JOIN active a ON a.snapshot_id=c.import_snapshot_id AND a.pipeline=c.pipeline
  WHERE c.object_id=ANY(p_object_ids)
), human_objects AS (
  SELECT object_id FROM rockdev.discovery_observations
  UNION SELECT object_id FROM rockdev.discovery_reviewed_objects
), imported_rows AS (
  SELECT c.* FROM rockdev.discovery_candidates c WHERE p_object_ids IS NULL AND c.pipeline<>'LIDAR_SCANNER'
  UNION ALL
  SELECT c.* FROM rockdev.discovery_candidates c WHERE c.object_id=ANY(p_object_ids) AND c.pipeline<>'LIDAR_SCANNER'
), retained AS (
  SELECT DISTINCT ON(c.object_id,c.pipeline) c.* FROM imported_rows c
  JOIN human_objects h ON h.object_id=c.object_id
  JOIN rockdev.candidate_import_snapshots imported ON imported.id=c.import_snapshot_id
    AND EXISTS(SELECT 1 FROM rockdev.candidate_import_activations activated WHERE activated.snapshot_id=imported.id)
  WHERE NOT EXISTS(SELECT 1 FROM current_rows n WHERE n.object_id=c.object_id AND n.pipeline=c.pipeline)
  ORDER BY c.object_id,c.pipeline,c.created_at DESC,c.id DESC
)
SELECT r.* FROM (SELECT * FROM current_rows UNION ALL SELECT * FROM retained) r
WHERE NOT EXISTS(SELECT 1 FROM rockdev.discovery_candidate_removals removed WHERE removed.object_id=r.object_id)
$read$;
