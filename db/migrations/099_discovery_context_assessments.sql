CREATE TABLE rockdev.discovery_context_assessments (
  id uuid PRIMARY KEY,
  object_id uuid NOT NULL REFERENCES rockdev.discovery_objects(id),
  candidate_id uuid NOT NULL REFERENCES rockdev.discovery_candidates(id),
  observation_id uuid REFERENCES rockdev.discovery_observations(id),
  context_epoch bigint NOT NULL REFERENCES rockdev.discovery_context_epochs(epoch),
  kind text NOT NULL CHECK(kind IN ('BOULDER','CLIFF_TO_APRON','LOW_CLIFF')),
  geology jsonb NOT NULL,
  geological_gate jsonb NOT NULL CHECK(geological_gate->>'decision' IN ('REJECT','NO_VETO')
    AND (geological_gate->>'scoreContribution')::numeric=0),
  exclusion_reasons text[] NOT NULL,
  excluded boolean NOT NULL,
  score_adjustment double precision NOT NULL CHECK(score_adjustment BETWEEN -.2 AND .2),
  source_state jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK(excluded=((geological_gate->>'decision'='REJECT') OR cardinality(exclusion_reasons)>0))
);
CREATE UNIQUE INDEX discovery_context_observed ON rockdev.discovery_context_assessments(candidate_id,observation_id,context_epoch)
  WHERE observation_id IS NOT NULL;
CREATE UNIQUE INDEX discovery_context_unreviewed ON rockdev.discovery_context_assessments(candidate_id,context_epoch)
  WHERE observation_id IS NULL;
CREATE INDEX discovery_context_object ON rockdev.discovery_context_assessments(object_id,context_epoch DESC);
CREATE INDEX discovery_candidate_context_selection ON rockdev.discovery_candidates(object_id,(engine='GEOMETRY') DESC,created_at DESC,score DESC,id DESC);

CREATE VIEW rockdev.discovery_context_targets WITH (security_invoker=true) AS
WITH selected AS (
  SELECT DISTINCT ON(object_id) * FROM rockdev.discovery_current_evidence
  ORDER BY object_id,(engine='GEOMETRY') DESC,created_at DESC,score DESC,id DESC
)
SELECT c.id candidate_id,c.object_id,coalesce(o.observation->>'kind',c.kind) kind,c.payload,c.location,c.footprint,
  o.id observation_id,o.actor_user_id,o.observation,
  (SELECT epoch FROM rockdev.discovery_context_epochs ORDER BY epoch DESC LIMIT 1) context_epoch
FROM selected c LEFT JOIN rockdev.discovery_effective_observations o ON o.object_id=c.object_id;

CREATE OR REPLACE VIEW rockdev.discovery_effective_candidates WITH (security_invoker=true) AS
WITH selected AS (
  SELECT DISTINCT ON(object_id) * FROM rockdev.discovery_current_evidence
  ORDER BY object_id,(engine='GEOMETRY') DESC,created_at DESC,score DESC,id DESC
), fused AS (
  SELECT object_id,array_agg(DISTINCT modality) modalities,
    max((payload->>'score')::double precision) raw_score
  FROM rockdev.discovery_current_evidence GROUP BY object_id
)
SELECT c.id,c.object_id,c.job_id,coalesce(o.observation->>'kind',c.kind) kind,c.modality,c.engine,c.source_id,c.source_sha256,
  c.location,c.footprint,c.created_at,c.payload,
  greatest(0,least(1,f.raw_score+coalesce(r.score_adjustment,a.score_adjustment,c.score-(c.payload->>'score')::double precision,0))) score,
  f.modalities,o.presence,coalesce(o.revision,0) revision,
  coalesce(r.geology,a.geology,c.payload->'geology') geology,
  coalesce(r.geological_gate,a.geological_gate,c.payload->'geologicalGate') geological_gate,
  coalesce(to_jsonb(r.exclusion_reasons),to_jsonb(a.exclusion_reasons),c.payload->'exclusionReasons')
    ||CASE WHEN o.presence='ABSENT' THEN '["HUMAN_RECORDED_ABSENCE"]'::jsonb ELSE '[]'::jsonb END exclusion_reasons,
  coalesce(r.excluded,a.excluded,c.excluded) OR coalesce(o.presence='ABSENT',false) OR (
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

CREATE TRIGGER discovery_context_assessment_immutable BEFORE UPDATE OR DELETE ON rockdev.discovery_context_assessments
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER discovery_context_assessment_no_truncate BEFORE TRUNCATE ON rockdev.discovery_context_assessments
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT ON rockdev.discovery_context_assessments TO rockdev_api;
    GRANT SELECT ON rockdev.discovery_context_targets TO rockdev_api;
  END IF;
END $$;
