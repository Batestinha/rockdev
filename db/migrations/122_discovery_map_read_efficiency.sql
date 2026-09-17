-- Keep inference and review policy unchanged, but sort/materialize candidate
-- identities instead of large raster-derived payloads. Decode selected policy
-- fields once so map filters do not decompress the same geometry repeatedly.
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
  UNION ALL
  SELECT id,queued_at,completed_at,'VISUAL'::text modality,
    payload->'imagery'->'source'->>'sourceId',payload->'imagery'->'source'->>'nativeCrs',
    payload->'imagery'->'cell'->'bounds'
  FROM rockdev.discovery_jobs WHERE kind='SCAN' AND state='COMPLETED' AND payload ? 'imagery'
), latest_scans AS (
  SELECT DISTINCT ON(modality,source_id,native_crs,cell) id,modality,source_id
  FROM scans WHERE source_id IS NOT NULL AND native_crs IS NOT NULL AND cell IS NOT NULL
  -- Request order prevents a delayed older scan from restoring an old policy.
  ORDER BY modality,source_id,native_crs,cell,queued_at DESC,completed_at DESC,id DESC
), current_candidates AS MATERIALIZED (
  SELECT c.id,c.object_id FROM rockdev.discovery_candidates c JOIN rockdev.discovery_jobs j ON j.id=c.job_id
  JOIN latest_scans scan ON scan.id=c.job_id AND scan.modality=c.modality AND scan.source_id=c.source_id
  LEFT JOIN active a ON a.modality=c.modality
  WHERE c.engine='GEOMETRY'
    OR (c.engine='OWL_VIT' AND a.model_sha256 IS NULL)
    OR (c.engine='TERRAIN_FCN' AND j.payload->'models'->'lidar'->>'sha256'=a.model_sha256)
    OR (c.engine='VISUAL_DETECTOR' AND j.payload->'models'->'visual'->>'sha256'=a.model_sha256)
), human_objects AS (
  SELECT object_id FROM rockdev.discovery_observations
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
  WHERE j.state='COMPLETED' AND NOT EXISTS(SELECT 1 FROM current_candidates n WHERE n.object_id=c.object_id)
), chosen AS (
  SELECT DISTINCT ON(c.object_id,c.modality,c.engine,c.source_id) c.id
  FROM retained r JOIN rockdev.discovery_candidates c ON c.id=r.id
  ORDER BY c.object_id,c.modality,c.engine,c.source_id,c.created_at DESC,c.id DESC
)
SELECT c.* FROM chosen s JOIN rockdev.discovery_candidates c ON c.id=s.id;

-- One policy implementation serves global reads and bounded map pages. A map
-- page supplies whole object identities, keeping cross-modality fusion intact.
CREATE FUNCTION rockdev.discovery_effective_candidate_read(p_object_ids uuid[] DEFAULT NULL)
RETURNS TABLE(id uuid,object_id uuid,job_id uuid,kind text,modality text,engine text,source_id text,source_sha256 text,
  location public.geometry,footprint public.geometry,created_at timestamptz,payload jsonb,score double precision,
  modalities text[],presence text,revision integer,geology jsonb,geological_gate jsonb,exclusion_reasons jsonb,excluded boolean) LANGUAGE sql STABLE SECURITY INVOKER AS $read$
WITH evidence AS MATERIALIZED (
  SELECT id,object_id,engine,created_at,score,modality,(payload->>'score')::double precision raw_score
  FROM rockdev.discovery_current_evidence
  WHERE p_object_ids IS NULL OR object_id=ANY(p_object_ids)
), selected AS MATERIALIZED (
  SELECT object_id,(array_agg(id ORDER BY (engine='GEOMETRY') DESC,created_at DESC,score DESC,id DESC))[1] id,
    array_agg(DISTINCT modality) modalities,max(raw_score) raw_score,bool_or(engine='GEOMETRY') geometric_support
  FROM evidence GROUP BY object_id
), policy AS MATERIALIZED (
  -- Decode the selected payload once; never sort/materialize its large geometry.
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
      AND (fields.metrics->>'heightMetres')::double precision BETWEEN 2 AND 5
      AND (fields.metrics->>'faceSlopeDegrees')::double precision >=45
      AND (fields.metrics->>'baseMeanSlopeDegrees')::double precision <=10
      AND (fields.metrics->>'baseP90SlopeDegrees')::double precision <=15
      AND (fields.metrics->>'baseMaxStepMetres')::double precision <=0.5,false)
  ) excluded
FROM policy fields JOIN rockdev.discovery_candidates c ON c.id=fields.id
LEFT JOIN rockdev.discovery_effective_observations o ON o.object_id=c.object_id
-- JSON numeric type is deliberate: a numeric-looking string is not a measured
-- height. Numeric comparisons avoid overflow for malformed historical values.
CROSS JOIN LATERAL(SELECT CASE WHEN jsonb_typeof(fields.metrics->'heightMetres')='number'
  THEN (fields.metrics->>'heightMetres')::numeric END height_metres) height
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
$read$;
CREATE OR REPLACE VIEW rockdev.discovery_effective_candidates WITH (security_invoker=true) AS
SELECT id,object_id,job_id,kind,modality,engine,source_id,source_sha256,
  location::public.geometry(Point,4326),footprint::public.geometry(Polygon,4326),created_at,payload,score,
  modalities,presence,revision,geology,geological_gate,exclusion_reasons,excluded
FROM rockdev.discovery_effective_candidate_read(NULL);
REVOKE ALL ON FUNCTION rockdev.discovery_effective_candidate_read(uuid[]) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT EXECUTE ON FUNCTION rockdev.discovery_effective_candidate_read(uuid[]) TO rockdev_api;
  END IF;
END $$;
