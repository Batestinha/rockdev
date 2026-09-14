-- Keep immutable engine receipts while exposing one current physical-object proposal.
CREATE VIEW rockdev.discovery_current_evidence WITH (security_invoker=true) AS
WITH active AS (
  SELECT DISTINCT ON(modality) modality,model_sha256 FROM rockdev.discovery_model_activations
  ORDER BY modality,created_at DESC,id DESC
)
SELECT DISTINCT ON(c.object_id,c.modality,c.engine,c.source_id) c.*
FROM rockdev.discovery_candidates c JOIN rockdev.discovery_jobs j ON j.id=c.job_id
LEFT JOIN active a ON a.modality=c.modality
WHERE c.engine='GEOMETRY'
  OR (c.engine='OWL_VIT' AND a.model_sha256 IS NULL)
  OR (c.engine='TERRAIN_FCN' AND j.payload->'models'->'lidar'->>'sha256'=a.model_sha256)
  OR (c.engine='VISUAL_DETECTOR' AND j.payload->'models'->'visual'->>'sha256'=a.model_sha256)
ORDER BY c.object_id,c.modality,c.engine,c.source_id,c.created_at DESC,c.id DESC;

CREATE VIEW rockdev.discovery_effective_candidates WITH (security_invoker=true) AS
WITH selected AS (
  SELECT DISTINCT ON(object_id) * FROM rockdev.discovery_current_evidence
  ORDER BY object_id,(engine='GEOMETRY') DESC,created_at DESC,score DESC,id DESC
), fused AS (
  SELECT object_id,array_agg(DISTINCT modality) modalities,
    max((payload->>'score')::double precision) raw_score
  FROM rockdev.discovery_current_evidence GROUP BY object_id
)
SELECT c.id,c.object_id,c.job_id,c.kind,c.modality,c.engine,c.source_id,c.source_sha256,
  c.location,c.footprint,c.created_at,c.payload,
  greatest(0,least(1,f.raw_score+coalesce(a.score_adjustment,c.score-(c.payload->>'score')::double precision,0))) score,
  f.modalities,o.presence,coalesce(o.revision,0) revision,
  coalesce(a.geology,c.payload->'geology') geology,
  coalesce(a.geological_gate,c.payload->'geologicalGate') geological_gate,
  coalesce(to_jsonb(a.exclusion_reasons),c.payload->'exclusionReasons') exclusion_reasons,
  coalesce(a.excluded,c.excluded) OR (
    c.kind='LOW_CLIFF' AND NOT coalesce(
      c.engine='GEOMETRY' AND c.payload->'base'<>'null'::jsonb
      AND (c.payload->'metrics'->>'heightMetres')::double precision BETWEEN 2 AND 5
      AND (c.payload->'metrics'->>'faceSlopeDegrees')::double precision >=45
      AND (c.payload->'metrics'->>'baseMeanSlopeDegrees')::double precision <=10
      AND (c.payload->'metrics'->>'baseP90SlopeDegrees')::double precision <=15
      AND (c.payload->'metrics'->>'baseMaxStepMetres')::double precision <=0.5,false)
  ) excluded
FROM selected c JOIN fused f USING(object_id)
LEFT JOIN rockdev.discovery_effective_observations o ON o.object_id=c.object_id
LEFT JOIN LATERAL(SELECT * FROM rockdev.discovery_object_assessments WHERE object_id=c.object_id ORDER BY created_at DESC,id DESC LIMIT 1) a ON true;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT ON rockdev.discovery_current_evidence,rockdev.discovery_effective_candidates TO rockdev_api;
  END IF;
END $$;
