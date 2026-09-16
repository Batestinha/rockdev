-- Nullable observation matching could not use either partial context index.
-- Coverage counts repeatedly scanned all assessments for each candidate.
CREATE INDEX discovery_context_candidate_epoch ON rockdev.discovery_context_assessments(candidate_id,context_epoch);

-- Share current evidence across selection and fusion; candidate policy is unchanged.
CREATE OR REPLACE VIEW rockdev.discovery_effective_candidates WITH (security_invoker=true) AS
WITH evidence AS MATERIALIZED (
  SELECT * FROM rockdev.discovery_current_evidence
), selected AS (
  SELECT DISTINCT ON(object_id) * FROM evidence
  ORDER BY object_id,(engine='GEOMETRY') DESC,created_at DESC,score DESC,id DESC
), fused AS (
  SELECT object_id,array_agg(DISTINCT modality) modalities,
    max((payload->>'score')::double precision) raw_score,bool_or(engine='GEOMETRY') geometric_support
  FROM evidence GROUP BY object_id
)
SELECT c.id,c.object_id,c.job_id,coalesce(o.observation->>'kind',c.kind) kind,c.modality,c.engine,c.source_id,c.source_sha256,
  c.location,c.footprint,c.created_at,c.payload,
  greatest(0,least(1,f.raw_score+coalesce(r.score_adjustment,a.score_adjustment,c.score-(c.payload->>'score')::double precision,0))) score,
  f.modalities,o.presence,coalesce(o.revision,0) revision,
  coalesce(r.geology,a.geology,c.payload->'geology') geology,
  jsonb_build_object('decision','NO_VETO','reasonCodes',jsonb_build_array('GEOLOGY_SCREENED_BEFORE_SCAN'),'evidenceIds','[]'::jsonb,'scoreContribution',0) geological_gate,
  coalesce(to_jsonb(r.exclusion_reasons),to_jsonb(a.exclusion_reasons),c.payload->'exclusionReasons')
    ||CASE WHEN o.presence='ABSENT' THEN '["HUMAN_RECORDED_ABSENCE"]'::jsonb ELSE '[]'::jsonb END
    ||CASE WHEN c.engine='OWL_VIT' AND NOT f.geometric_support AND coalesce(o.presence<>'PRESENT',true)
      THEN '["BOOTSTRAP_VISUAL_REVIEW_REQUIRED"]'::jsonb ELSE '[]'::jsonb END
    ||CASE WHEN height_gate.reason IS NOT NULL THEN jsonb_build_array(height_gate.reason) ELSE '[]'::jsonb END exclusion_reasons,
  (CASE WHEN coalesce(r.geological_gate,a.geological_gate,c.payload->'geologicalGate')->>'decision'='REJECT'
    THEN jsonb_array_length(coalesce(to_jsonb(r.exclusion_reasons),to_jsonb(a.exclusion_reasons),c.payload->'exclusionReasons','[]'::jsonb))>0
    ELSE coalesce(r.excluded,a.excluded,c.excluded) END) OR coalesce(o.presence='ABSENT',false)
    OR height_gate.reason IS NOT NULL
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
-- JSON numeric type is deliberate: a numeric-looking string is not a measured
-- height. Numeric comparisons avoid overflow for malformed historical values.
CROSS JOIN LATERAL(SELECT CASE WHEN jsonb_typeof(c.payload->'metrics'->'heightMetres')='number'
  THEN (c.payload->'metrics'->>'heightMetres')::numeric END height_metres) height
CROSS JOIN LATERAL(SELECT CASE coalesce(o.observation->>'kind',c.kind)
WHEN 'BOULDER' THEN CASE
  WHEN c.kind<>'BOULDER' OR height.height_metres IS NULL THEN 'BOULDER_HEIGHT_UNVERIFIED'
  WHEN height.height_metres<2 THEN 'BOULDER_HEIGHT_BELOW_MINIMUM'
  WHEN height.height_metres>5 THEN 'BOULDER_HEIGHT_ABOVE_MAXIMUM'
END
WHEN 'CLIFF_TO_APRON' THEN CASE
  WHEN c.kind<>'CLIFF_TO_APRON' OR height.height_metres IS NULL THEN 'APRON_SOURCE_HEIGHT_UNVERIFIED'
  WHEN height.height_metres<=5 THEN 'APRON_SOURCE_HEIGHT_NOT_ABOVE_SHORT_CLIFF_MAXIMUM'
END END reason) height_gate
LEFT JOIN LATERAL(SELECT * FROM rockdev.discovery_object_assessments WHERE object_id=c.object_id AND observation_id=o.id ORDER BY created_at DESC,id DESC LIMIT 1) a ON true
LEFT JOIN rockdev.discovery_context_assessments r ON r.candidate_id=c.id AND r.observation_id IS NOT DISTINCT FROM o.id
  AND r.context_epoch=(SELECT epoch FROM rockdev.discovery_context_epochs ORDER BY epoch DESC LIMIT 1);
