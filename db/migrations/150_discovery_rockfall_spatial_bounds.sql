-- National status reads use indexed spatial neighbors and set joins. Never
-- rescan the entire materialized neighbor list for each search area.
CREATE OR REPLACE FUNCTION rockdev.discovery_effective_candidate_read(p_object_ids uuid[] DEFAULT NULL)
RETURNS TABLE(id uuid,object_id uuid,job_id uuid,kind text,modality text,engine text,source_id text,source_sha256 text,
  location public.geometry,footprint public.geometry,created_at timestamptz,payload jsonb,score double precision,
  modalities text[],presence text,revision integer,geology jsonb,geological_gate jsonb,exclusion_reasons jsonb,excluded boolean)
LANGUAGE sql STABLE SECURITY INVOKER SET jit=off AS $$
WITH policy AS MATERIALIZED (SELECT policy FROM rockdev.discovery_feedback_policy WHERE singleton LIMIT 1),
base AS MATERIALIZED (SELECT * FROM rockdev.discovery_candidate_base_read(p_object_ids)),
-- Include direct detections just beyond this page's spacing radius so a hidden
-- neighboring area cannot itself suppress an otherwise eligible area.
nearby_ids AS MATERIALIZED (
  SELECT DISTINCT n.object_id FROM base a CROSS JOIN policy p JOIN rockdev.discovery_candidates n
    ON ST_DWithin(n.location::geography,a.location::geography,
      greatest((p.policy->>'rockfallSpacingMetres')::float,(p.policy->>'rockfallDirectExclusionMetres')::float)
        +(p.policy->>'rockfallDirectExclusionMetres')::float)
  WHERE p_object_ids IS NOT NULL AND a.kind='CLIFF_TO_APRON' AND n.kind IN ('BOULDER','CLIFF_TO_APRON')
), neighbors AS MATERIALIZED (
  SELECT * FROM base WHERE p_object_ids IS NULL
  UNION ALL
  SELECT * FROM rockdev.discovery_candidate_base_read(ARRAY(SELECT object_id FROM nearby_ids)) WHERE p_object_ids IS NOT NULL
), direct_pairs AS MATERIALIZED (
  SELECT DISTINCT a.object_id,a.location,raw.object_id neighbor_id FROM neighbors a CROSS JOIN policy p
  JOIN rockdev.discovery_candidates raw ON raw.kind='BOULDER'
    AND ST_DWithin(raw.location::geography,a.location::geography,(p.policy->>'rockfallDirectExclusionMetres')::float)
  WHERE a.kind='CLIFF_TO_APRON'
), direct_blocked AS MATERIALIZED (
  SELECT DISTINCT pair.object_id FROM direct_pairs pair JOIN neighbors d ON d.object_id=pair.neighbor_id CROSS JOIN policy p
  WHERE CASE WHEN d.kind='BOULDER' AND NOT d.excluded THEN
    ST_DWithin(d.location::geography,pair.location::geography,(p.policy->>'rockfallDirectExclusionMetres')::float) ELSE false END
), spacing_pairs AS MATERIALIZED (
  SELECT DISTINCT a.object_id,a.location,a.score,raw.object_id neighbor_id FROM base a CROSS JOIN policy p
  JOIN rockdev.discovery_candidates raw ON raw.kind='CLIFF_TO_APRON'
    AND ST_DWithin(raw.location::geography,a.location::geography,(p.policy->>'rockfallSpacingMetres')::float)
  WHERE a.kind='CLIFF_TO_APRON'
), spaced AS MATERIALIZED (
  SELECT DISTINCT pair.object_id FROM spacing_pairs pair JOIN neighbors n ON n.object_id=pair.neighbor_id CROSS JOIN policy p
  LEFT JOIN direct_blocked blocked ON blocked.object_id=n.object_id
  -- Keep eligibility tied to the pair. Filtering an opaque function result
  -- first can underestimate it as two rows and rescan it for every pair.
  WHERE blocked.object_id IS NULL AND CASE WHEN n.kind='CLIFF_TO_APRON' AND NOT n.excluded THEN
    n.object_id<>pair.object_id AND (n.score,n.object_id)>(pair.score,pair.object_id)
    AND ST_DWithin(n.location::geography,pair.location::geography,(p.policy->>'rockfallSpacingMetres')::float) ELSE false END
), decisions AS (
 SELECT a.*,CASE WHEN d.object_id IS NOT NULL THEN 'DIRECT_BOULDERS_NEARBY'
   WHEN s.object_id IS NOT NULL THEN 'ROCKFALL_AREA_NEARBY' END suppression,
   CASE WHEN a.kind='CLIFF_TO_APRON' THEN rockdev.discovery_rockfall_feedback(a.object_id) END feedback
 FROM base a LEFT JOIN direct_blocked d USING(object_id) LEFT JOIN spaced s USING(object_id)
)
SELECT id,object_id,job_id,kind,modality,engine,source_id,source_sha256,location,footprint,created_at,payload,
  least(1,score+coalesce((feedback->>'scoreContribution')::float,0)),modalities,presence,revision,geology,geological_gate,
  exclusion_reasons||CASE WHEN suppression IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(suppression) END,
  excluded OR suppression IS NOT NULL FROM decisions
$$;
