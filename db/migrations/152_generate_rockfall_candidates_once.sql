-- Rockfall spacing and direct-boulder exclusion are admission rules. Apply
-- them once when a scan is published (see admitRockfallArea), rather than
-- repeating national spatial joins on every map and status read.
--
-- Remove unreviewed stored proposals that the current 50 m admission policy
-- would reject. Human-linked evidence remains available as workflow history.
CREATE TEMP TABLE discovery_current_candidate ON COMMIT DROP AS
SELECT * FROM rockdev.discovery_candidate_base_read(NULL);
CREATE INDEX discovery_current_candidate_location_gix
  ON discovery_current_candidate USING gist((location::geography));
CREATE INDEX discovery_current_candidate_kind_excluded_idx
  ON discovery_current_candidate(kind,excluded);
ANALYZE discovery_current_candidate;

CREATE TEMP TABLE discovery_rockfall_prune ON COMMIT DROP AS
WITH direct_blocked AS MATERIALIZED (
  SELECT DISTINCT area.object_id
  FROM discovery_current_candidate area
  JOIN discovery_current_candidate direct ON direct.kind='BOULDER' AND NOT direct.excluded
    AND ST_DWithin(direct.location::geography,area.location::geography,50)
  WHERE area.kind='CLIFF_TO_APRON' AND NOT area.excluded
), spaced AS MATERIALIZED (
  SELECT DISTINCT area.object_id
  FROM discovery_current_candidate area
  JOIN discovery_current_candidate stronger ON stronger.kind='CLIFF_TO_APRON' AND NOT stronger.excluded
    AND stronger.object_id<>area.object_id
    AND (stronger.score,stronger.object_id)>(area.score,area.object_id)
    AND ST_DWithin(stronger.location::geography,area.location::geography,50)
  LEFT JOIN direct_blocked blocked ON blocked.object_id=stronger.object_id
  WHERE area.kind='CLIFF_TO_APRON' AND NOT area.excluded AND blocked.object_id IS NULL
), policy_rejected AS MATERIALIZED (
  SELECT object_id
  FROM discovery_current_candidate
  WHERE kind='CLIFF_TO_APRON' AND excluded
    AND exclusion_reasons ?| ARRAY[
      'APRON_SOURCE_HEIGHT_UNVERIFIED',
      'APRON_SOURCE_HEIGHT_NOT_ABOVE_ROCKFALL_MINIMUM'
    ]
), rejected AS (
  SELECT object_id FROM direct_blocked
  UNION SELECT object_id FROM spaced
  UNION SELECT object_id FROM policy_rejected
)
SELECT rejected.object_id
FROM rejected
WHERE NOT EXISTS(SELECT 1 FROM rockdev.discovery_observations observed WHERE observed.object_id=rejected.object_id)
  AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_place_reviews review WHERE review.object_id=rejected.object_id)
  AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_boulder_links link WHERE link.object_id=rejected.object_id)
  AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_objects object WHERE object.id=rejected.object_id AND object.boulder_id IS NOT NULL);

-- Context assessments are derived records for the proposal being removed. The
-- immutability guard is restored inside the same migration transaction.
ALTER TABLE rockdev.discovery_context_assessments DISABLE TRIGGER discovery_context_assessment_immutable;
DELETE FROM rockdev.discovery_context_assessments assessment
USING rockdev.discovery_candidates candidate,discovery_rockfall_prune rejected
WHERE assessment.candidate_id=candidate.id AND candidate.object_id=rejected.object_id;
ALTER TABLE rockdev.discovery_context_assessments ENABLE TRIGGER discovery_context_assessment_immutable;
ALTER TABLE rockdev.discovery_candidates DISABLE TRIGGER discovery_immutable;
DELETE FROM rockdev.discovery_candidates candidate
USING discovery_rockfall_prune rejected
WHERE candidate.object_id=rejected.object_id;
ALTER TABLE rockdev.discovery_candidates ENABLE TRIGGER discovery_immutable;

-- The current-evidence view is intentionally national. A bounded map page must
-- constrain candidate identities before the DISTINCT/current-scan work, not
-- filter the national result afterwards.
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
  UNION ALL
  SELECT id,queued_at,completed_at,'VISUAL'::text modality,
    payload->'imagery'->'source'->>'sourceId',payload->'imagery'->'source'->>'nativeCrs',
    payload->'imagery'->'cell'->'bounds'
  FROM rockdev.discovery_jobs WHERE kind='SCAN' AND state='COMPLETED' AND payload ? 'imagery'
), latest_scans AS (
  SELECT DISTINCT ON(modality,source_id,native_crs,cell) id,modality,source_id
  FROM scans WHERE source_id IS NOT NULL AND native_crs IS NOT NULL AND cell IS NOT NULL
  ORDER BY modality,source_id,native_crs,cell,queued_at DESC,completed_at DESC,id DESC
), current_candidates AS MATERIALIZED (
  SELECT c.id,c.object_id FROM rockdev.discovery_candidates c
  JOIN rockdev.discovery_jobs j ON j.id=c.job_id
  JOIN latest_scans scan ON scan.id=c.job_id AND scan.modality=c.modality AND scan.source_id=c.source_id
  LEFT JOIN active a ON a.modality=c.modality
  WHERE c.object_id=ANY(p_object_ids) AND (c.engine='GEOMETRY'
    OR (c.engine='OWL_VIT' AND a.model_sha256 IS NULL)
    OR (c.engine='TERRAIN_FCN' AND j.payload->'models'->'lidar'->>'sha256'=a.model_sha256)
    OR (c.engine='VISUAL_DETECTOR' AND j.payload->'models'->'visual'->>'sha256'=a.model_sha256))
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
SELECT c.* FROM chosen selected JOIN rockdev.discovery_candidates c ON c.id=selected.id;
$read$;

CREATE OR REPLACE FUNCTION rockdev.discovery_candidate_base_read(p_object_ids uuid[] DEFAULT NULL)
RETURNS TABLE(id uuid,object_id uuid,job_id uuid,kind text,modality text,engine text,source_id text,source_sha256 text,
  location public.geometry,footprint public.geometry,created_at timestamptz,payload jsonb,score double precision,
  modalities text[],presence text,revision integer,geology jsonb,geological_gate jsonb,exclusion_reasons jsonb,excluded boolean)
LANGUAGE sql STABLE SECURITY INVOKER SET jit=off AS $read$
WITH current AS MATERIALIZED (
  SELECT * FROM rockdev.discovery_current_evidence WHERE p_object_ids IS NULL
  UNION ALL
  SELECT * FROM rockdev.discovery_current_evidence_read(p_object_ids) WHERE p_object_ids IS NOT NULL
), evidence AS MATERIALIZED (
  SELECT id,object_id,engine,created_at,score,modality,(payload->>'score')::double precision raw_score FROM current
), selected AS MATERIALIZED (
  SELECT object_id,(array_agg(id ORDER BY (engine='GEOMETRY') DESC,created_at DESC,score DESC,id DESC))[1] id,
    array_agg(DISTINCT modality) modalities,max(raw_score) raw_score,bool_or(engine='GEOMETRY') geometric_support
  FROM evidence GROUP BY object_id
), policy AS MATERIALIZED (
  SELECT s.*,p.metrics,p.base<>'null'::jsonb has_base,p.geology,
    p."geologicalGate" geological_gate,p."exclusionReasons" exclusion_reasons,p.score selected_raw_score
  FROM selected s JOIN rockdev.discovery_candidates c ON c.id=s.id
  CROSS JOIN LATERAL jsonb_to_record(c.payload) p(score double precision,metrics jsonb,base jsonb,geology jsonb,"geologicalGate" jsonb,"exclusionReasons" jsonb)
)
SELECT c.id,c.object_id,c.job_id,coalesce(o.observation->>'kind',c.kind) kind,c.modality,c.engine,c.source_id,c.source_sha256,
  c.location,c.footprint,c.created_at,c.payload,
  greatest(0,least(1,fields.raw_score+coalesce(r.score_adjustment,a.score_adjustment,c.score-fields.selected_raw_score,0))) score,
  fields.modalities,o.presence,coalesce(o.revision,0) revision,
  coalesce(r.geology,a.geology,fields.geology) geology,
  jsonb_build_object('decision','NO_VETO','reasonCodes',jsonb_build_array('GEOLOGY_SCREENED_BEFORE_SCAN'),'evidenceIds','[]'::jsonb,'scoreContribution',0) geological_gate,
  coalesce(to_jsonb(r.exclusion_reasons),to_jsonb(a.exclusion_reasons),fields.exclusion_reasons)
    ||CASE WHEN o.presence='ABSENT' THEN '["HUMAN_RECORDED_ABSENCE"]'::jsonb ELSE '[]'::jsonb END
    ||CASE WHEN c.engine='OWL_VIT' AND NOT fields.geometric_support AND coalesce(o.presence<>'PRESENT',true)
      THEN '["BOOTSTRAP_VISUAL_REVIEW_REQUIRED"]'::jsonb ELSE '[]'::jsonb END
    ||CASE WHEN height_gate.reason IS NOT NULL THEN jsonb_build_array(height_gate.reason) ELSE '[]'::jsonb END exclusion_reasons,
  (CASE WHEN coalesce(r.geological_gate,a.geological_gate,fields.geological_gate)->>'decision'='REJECT'
    THEN jsonb_array_length(coalesce(to_jsonb(r.exclusion_reasons),to_jsonb(a.exclusion_reasons),fields.exclusion_reasons,'[]'::jsonb))>0
    ELSE coalesce(r.excluded,a.excluded,c.excluded) END) OR coalesce(o.presence='ABSENT',false)
    OR height_gate.reason IS NOT NULL
    OR (c.engine='OWL_VIT' AND NOT fields.geometric_support AND coalesce(o.presence<>'PRESENT',true)) OR (
    coalesce(o.observation->>'kind',c.kind)='LOW_CLIFF' AND NOT coalesce(
      c.kind='LOW_CLIFF' AND c.engine='GEOMETRY' AND fields.has_base
      AND (fields.metrics->>'heightMetres')::double precision BETWEEN 2 AND 10
      AND (fields.metrics->>'faceSlopeDegrees')::double precision >=45
      AND (fields.metrics->>'baseMeanSlopeDegrees')::double precision <=10
      AND (fields.metrics->>'baseP90SlopeDegrees')::double precision <=15
      AND (fields.metrics->>'baseMaxStepMetres')::double precision <=0.5,false)
  ) excluded
FROM policy fields JOIN rockdev.discovery_candidates c ON c.id=fields.id
LEFT JOIN rockdev.discovery_effective_observations o ON o.object_id=c.object_id
CROSS JOIN LATERAL(SELECT CASE WHEN jsonb_typeof(fields.metrics->'heightMetres')='number'
  THEN (fields.metrics->>'heightMetres')::numeric END height_metres) height
CROSS JOIN LATERAL(SELECT CASE coalesce(o.observation->>'kind',c.kind)
WHEN 'BOULDER' THEN CASE
  WHEN c.kind<>'BOULDER' OR height.height_metres IS NULL THEN 'BOULDER_HEIGHT_UNVERIFIED'
  WHEN height.height_metres<2 THEN 'BOULDER_HEIGHT_BELOW_MINIMUM'
  WHEN height.height_metres>10 THEN 'BOULDER_HEIGHT_ABOVE_MAXIMUM'
END
WHEN 'CLIFF_TO_APRON' THEN CASE
  WHEN c.kind<>'CLIFF_TO_APRON' OR height.height_metres IS NULL THEN 'APRON_SOURCE_HEIGHT_UNVERIFIED'
  WHEN height.height_metres<=20 THEN 'APRON_SOURCE_HEIGHT_NOT_ABOVE_ROCKFALL_MINIMUM'
END END reason) height_gate
LEFT JOIN LATERAL(SELECT * FROM rockdev.discovery_object_assessments WHERE object_id=c.object_id AND observation_id=o.id ORDER BY created_at DESC,id DESC LIMIT 1) a ON true
LEFT JOIN rockdev.discovery_context_assessments r ON r.candidate_id=c.id AND r.observation_id IS NOT DISTINCT FROM o.id
  AND r.context_epoch=(SELECT epoch FROM rockdev.discovery_context_epochs ORDER BY epoch DESC LIMIT 1);
$read$;

-- Later confirmed boulders can still improve the ranking of a search area. The
-- count is set-based; it does not decide whether the proposal exists.
CREATE OR REPLACE FUNCTION rockdev.discovery_effective_candidate_read(p_object_ids uuid[] DEFAULT NULL)
RETURNS TABLE(id uuid,object_id uuid,job_id uuid,kind text,modality text,engine text,source_id text,source_sha256 text,
  location public.geometry,footprint public.geometry,created_at timestamptz,payload jsonb,score double precision,
  modalities text[],presence text,revision integer,geology jsonb,geological_gate jsonb,exclusion_reasons jsonb,excluded boolean)
LANGUAGE sql STABLE SECURITY INVOKER SET jit=off AS $read$
WITH policy AS MATERIALIZED (SELECT policy FROM rockdev.discovery_feedback_policy WHERE singleton LIMIT 1),
base AS MATERIALIZED (SELECT * FROM rockdev.discovery_candidate_base_read(p_object_ids)),
feedback AS MATERIALIZED (
  SELECT area.object_id,count(DISTINCT coalesce(review.object_id,link.object_id,object.id,boulder.id))::int finds
  FROM base area
  JOIN rockdev.discovery_objects origin ON origin.id=area.object_id
  CROSS JOIN policy p
  JOIN rockdev.boulders boulder ON ST_DWithin(boulder.location::geography,area.location::geography,
    (p.policy->>'rockfallFeedbackRadiusMetres')::float)
  LEFT JOIN rockdev.discovery_reviewed_objects review ON review.place_id=boulder.id AND review.place_kind='BOULDER'
  LEFT JOIN rockdev.discovery_boulder_links link ON link.boulder_id=boulder.id
  LEFT JOIN rockdev.discovery_objects object ON object.boulder_id=boulder.id
  WHERE area.kind='CLIFF_TO_APRON' AND boulder.place_epoch=2 AND boulder.feature_kind='BOULDER'
    AND boulder.tombstoned_at IS NULL AND boulder.standalone_lifecycle<>'BUSTED' AND boulder.created_at>origin.created_at
  GROUP BY area.object_id
)
SELECT base.id,base.object_id,base.job_id,base.kind,base.modality,base.engine,base.source_id,base.source_sha256,
  base.location,base.footprint,base.created_at,base.payload,
  least(1,base.score+least(.2,coalesce(feedback.finds,0)*.04)),base.modalities,base.presence,base.revision,
  base.geology,base.geological_gate,base.exclusion_reasons,base.excluded
FROM base LEFT JOIN feedback USING(object_id);
$read$;

CREATE OR REPLACE VIEW rockdev.discovery_effective_candidates WITH (security_invoker=true) AS
SELECT id,object_id,job_id,kind,modality,engine,source_id,source_sha256,
  location::public.geometry(Point,4326),footprint::public.geometry(Polygon,4326),created_at,payload,score,
  modalities,presence,revision,geology,geological_gate,exclusion_reasons,excluded
FROM rockdev.discovery_effective_candidate_read(NULL);

REVOKE ALL ON FUNCTION rockdev.discovery_current_evidence_read(uuid[]) FROM PUBLIC;
DO $$ DECLARE reader text; BEGIN
  FOREACH reader IN ARRAY ARRAY['rockdev_api','rockdev_map_pack_worker','rockdev_operator','rockdev_mergin_worker'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=reader) THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION rockdev.discovery_current_evidence_read(uuid[]) TO %I',reader);
    END IF;
  END LOOP;
END $$;
