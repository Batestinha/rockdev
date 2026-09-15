-- The bootstrap visual model has not passed local object-quality qualification.
-- Preserve its independent leads for review; do not expose them as candidates
-- without geometric corroboration or an accepted human-positive observation.
-- A qualified trained visual model remains an independent prediction source.
CREATE OR REPLACE VIEW rockdev.discovery_effective_candidates WITH (security_invoker=true) AS
WITH selected AS (
  SELECT DISTINCT ON(object_id) * FROM rockdev.discovery_current_evidence
  ORDER BY object_id,(engine='GEOMETRY') DESC,created_at DESC,score DESC,id DESC
), fused AS (
  SELECT object_id,array_agg(DISTINCT modality) modalities,
    max((payload->>'score')::double precision) raw_score,bool_or(engine='GEOMETRY') geometric_support
  FROM rockdev.discovery_current_evidence GROUP BY object_id
)
SELECT c.id,c.object_id,c.job_id,coalesce(o.observation->>'kind',c.kind) kind,c.modality,c.engine,c.source_id,c.source_sha256,
  c.location,c.footprint,c.created_at,c.payload,
  greatest(0,least(1,f.raw_score+coalesce(r.score_adjustment,a.score_adjustment,c.score-(c.payload->>'score')::double precision,0))) score,
  f.modalities,o.presence,coalesce(o.revision,0) revision,
  coalesce(r.geology,a.geology,c.payload->'geology') geology,
  coalesce(r.geological_gate,a.geological_gate,c.payload->'geologicalGate') geological_gate,
  coalesce(to_jsonb(r.exclusion_reasons),to_jsonb(a.exclusion_reasons),c.payload->'exclusionReasons')
    ||CASE WHEN o.presence='ABSENT' THEN '["HUMAN_RECORDED_ABSENCE"]'::jsonb ELSE '[]'::jsonb END
    ||CASE WHEN c.engine='OWL_VIT' AND NOT f.geometric_support AND coalesce(o.presence<>'PRESENT',true)
      THEN '["BOOTSTRAP_VISUAL_REVIEW_REQUIRED"]'::jsonb ELSE '[]'::jsonb END exclusion_reasons,
  coalesce(r.excluded,a.excluded,c.excluded) OR coalesce(o.presence='ABSENT',false)
    OR (c.engine='OWL_VIT' AND NOT f.geometric_support AND coalesce(o.presence<>'PRESENT',true)) OR (
    coalesce(o.observation->>'kind',c.kind)='LOW_CLIFF' AND NOT coalesce(
      c.kind='LOW_CLIFF' AND c.engine='GEOMETRY' AND c.payload->'base'<>'null'::jsonb
      AND (c.payload->'metrics'->>'heightMetres')::double precision BETWEEN 2 AND 5
      AND (c.payload->'metrics'->>'faceSlopeDegrees')::double precision >=45
      AND (c.payload->'metrics'->>'baseMeanSlopeDegrees')::double precision <=10
      AND (c.payload->'metrics'->>'baseP90SlopeDegrees')::double precision <=15
      AND (c.payload->'metrics'->>'baseMaxStepMetres')::double precision <=0.5,false)
  ) excluded
FROM selected c JOIN fused f USING(object_id)
LEFT JOIN rockdev.discovery_effective_observations o ON o.object_id=c.object_id
LEFT JOIN LATERAL(SELECT * FROM rockdev.discovery_object_assessments WHERE object_id=c.object_id AND observation_id=o.id ORDER BY created_at DESC,id DESC LIMIT 1) a ON true
LEFT JOIN rockdev.discovery_context_assessments r ON r.candidate_id=c.id AND r.observation_id IS NOT DISTINCT FROM o.id
  AND r.context_epoch=(SELECT epoch FROM rockdev.discovery_context_epochs ORDER BY epoch DESC LIMIT 1);
