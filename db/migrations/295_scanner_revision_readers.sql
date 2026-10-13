-- Geographic replacement is shared by list, map, count and offline readers.
CREATE OR REPLACE FUNCTION rockdev.discovery_current_evidence_read(p_object_ids uuid[])
RETURNS SETOF rockdev.discovery_candidates LANGUAGE sql STABLE CALLED ON NULL INPUT SECURITY INVOKER SET jit=off AS $read$
WITH active AS (
  SELECT DISTINCT ON(modality) modality,model_sha256 FROM rockdev.discovery_model_activations
  ORDER BY modality,created_at DESC,id DESC
), scans AS (
  SELECT j.id,queued_at,completed_at,binding.revision_id,'LIDAR'::text modality,
    payload->'terrain'->'source'->>'sourceId' source_id,
    payload->'terrain'->'source'->>'nativeCrs' native_crs,
    payload->'terrain'->'cell'->'bounds' cell
  FROM rockdev.discovery_jobs j JOIN rockdev.discovery_scan_revision_bindings binding ON binding.job_id=j.id WHERE kind='SCAN' AND state='COMPLETED' AND payload ? 'terrain' AND rockdev.discovery_evidence_generation(payload)=0
), latest_scans AS (
  SELECT DISTINCT ON(modality,source_id,native_crs,cell,revision_id) id,modality,source_id
  FROM scans WHERE source_id IS NOT NULL AND native_crs IS NOT NULL AND cell IS NOT NULL
  -- Request order prevents a delayed older scan from restoring an old policy.
  ORDER BY modality,source_id,native_crs,cell,revision_id,queued_at DESC,completed_at DESC,id DESC
), eligible_candidates AS MATERIALIZED (
  SELECT c.id,c.object_id,binding.revision_id,rockdev.discovery_evidence_generation(j.payload) generation
  FROM rockdev.discovery_candidates c JOIN rockdev.discovery_jobs j ON j.id=c.job_id
  JOIN rockdev.discovery_scan_revision_bindings binding ON binding.job_id=j.id
  LEFT JOIN latest_scans scan ON scan.id=c.job_id AND scan.modality=c.modality AND scan.source_id=c.source_id
  LEFT JOIN rockdev.discovery_candidate_coverage coverage ON coverage.candidate_id=c.id
  LEFT JOIN active a ON a.modality=c.modality
  WHERE (p_object_ids IS NULL OR c.object_id=ANY(p_object_ids)) AND j.state='COMPLETED'
    AND (scan.id IS NOT NULL OR rockdev.discovery_evidence_generation(j.payload)>0)
    AND rockdev.discovery_visible_scanner_revision(binding.revision_id)
    AND (coverage.state IS DISTINCT FROM 'REPLACED' OR current_setting('rockdev.scanner_history',true)='true') AND c.modality='LIDAR' AND (c.engine IN ('GEOMETRY','POINT_CLOUD_V1')
    OR (c.engine='TERRAIN_FCN' AND j.payload->'models'->'lidar'->>'sha256'=a.model_sha256))
), current_candidates AS MATERIALIZED (
  SELECT id,object_id FROM (SELECT e.*,max(generation) OVER(PARTITION BY object_id,revision_id) newest FROM eligible_candidates e) ranked
  WHERE generation=newest
), human_objects AS (
  SELECT object_id FROM rockdev.discovery_observations
  UNION SELECT object_id FROM rockdev.discovery_reviewed_objects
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
  WHERE (p_object_ids IS NULL OR c.object_id=ANY(p_object_ids)) AND c.modality='LIDAR' AND j.state='COMPLETED' AND NOT EXISTS(SELECT 1 FROM current_candidates n WHERE n.object_id=c.object_id)
), chosen AS (
  SELECT DISTINCT ON(c.object_id,c.modality,c.engine,c.source_id,binding.revision_id) c.id
  FROM retained r JOIN rockdev.discovery_candidates c ON c.id=r.id JOIN rockdev.discovery_scan_revision_bindings binding ON binding.job_id=c.job_id
  ORDER BY c.object_id,c.modality,c.engine,c.source_id,binding.revision_id,c.created_at DESC,c.id DESC
)
SELECT c.* FROM chosen s JOIN rockdev.discovery_candidates c ON c.id=s.id
WHERE c.modality='LIDAR' AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_candidate_removals removed WHERE removed.object_id=c.object_id)
UNION ALL SELECT c.* FROM rockdev.discovery_candidates c JOIN rockdev.discovery_jobs j ON j.id=c.job_id
WHERE c.id=nullif(current_setting('rockdev.scanner_candidate',true),'')::uuid AND j.state='COMPLETED'
 AND (p_object_ids IS NULL OR c.object_id=ANY(p_object_ids))
 AND NOT EXISTS(SELECT 1 FROM chosen WHERE id=c.id);
$read$;
CREATE OR REPLACE VIEW rockdev.discovery_current_evidence WITH (security_invoker=true) AS
 SELECT * FROM rockdev.discovery_current_evidence_read(NULL);

CREATE OR REPLACE FUNCTION rockdev.discovery_candidate_base_read(p_object_ids uuid[] DEFAULT NULL)
RETURNS TABLE(id uuid,object_id uuid,job_id uuid,kind text,modality text,engine text,source_id text,source_sha256 text,
  location public.geometry,footprint public.geometry,created_at timestamptz,payload jsonb,score double precision,
  modalities text[],presence text,revision integer,geology jsonb,geological_gate jsonb,exclusion_reasons jsonb,excluded boolean)
LANGUAGE sql STABLE SECURITY INVOKER AS $read$
WITH current AS MATERIALIZED (
  SELECT id,object_id,engine,created_at,score,modality,job_id,payload->>'score' raw_score
  FROM rockdev.discovery_current_evidence WHERE p_object_ids IS NULL
    AND (nullif(current_setting('rockdev.scanner_candidate',true),'') IS NULL OR object_id IS DISTINCT FROM (SELECT object_id FROM rockdev.discovery_candidates WHERE id=nullif(current_setting('rockdev.scanner_candidate',true),'')::uuid) OR id=nullif(current_setting('rockdev.scanner_candidate',true),'')::uuid)
  UNION ALL
  SELECT id,object_id,engine,created_at,score,modality,job_id,payload->>'score' raw_score
  FROM rockdev.discovery_current_evidence_read(p_object_ids) WHERE p_object_ids IS NOT NULL
    AND (nullif(current_setting('rockdev.scanner_candidate',true),'') IS NULL OR object_id IS DISTINCT FROM (SELECT object_id FROM rockdev.discovery_candidates WHERE id=nullif(current_setting('rockdev.scanner_candidate',true),'')::uuid) OR id=nullif(current_setting('rockdev.scanner_candidate',true),'')::uuid)
), evidence AS MATERIALIZED (
  SELECT current.*,raw_score::double precision numeric_score,b.revision_id FROM current JOIN rockdev.discovery_scan_revision_bindings b ON b.job_id=current.job_id
), selected AS MATERIALIZED (
  SELECT object_id,revision_id,(array_agg(id ORDER BY (engine='POINT_CLOUD_V1') DESC,(engine='GEOMETRY') DESC,created_at DESC,score DESC,id DESC))[1] id,
    array_agg(DISTINCT modality) modalities,max(numeric_score) raw_score,bool_or(engine IN ('GEOMETRY','POINT_CLOUD_V1')) geometric_support
  FROM evidence GROUP BY object_id,revision_id
), policy AS MATERIALIZED (
  SELECT s.*,p.metrics,p.base<>'null'::jsonb has_base,p.geology,
    p."geologicalGate" geological_gate,p."exclusionReasons" exclusion_reasons,p.score selected_raw_score
  FROM selected s JOIN rockdev.discovery_candidates c ON c.id=s.id
  CROSS JOIN LATERAL jsonb_to_record(c.payload) p(score double precision,metrics jsonb,base jsonb,geology jsonb,"geologicalGate" jsonb,"exclusionReasons" jsonb)
)
SELECT c.id,c.object_id,c.job_id,coalesce(o.observation->>'kind',c.kind) kind,c.modality,c.engine,c.source_id,c.source_sha256,
  c.location,c.footprint,c.created_at,c.payload||jsonb_build_object('scanFreshness',
    CASE coverage.state WHEN 'REPLACED' THEN 'NOT_REDETECTED' WHEN 'STALE' THEN 'STALE' WHEN 'EXCLUDED' THEN 'POLICY_EXCLUDED' ELSE 'CURRENT' END,
    'scannerRevision',jsonb_build_object('id',scanner.id,'label',scanner.label,'engine',scanner.engine,'firstSeenAt',scanner.first_seen_at,
      'current',coalesce(scanner.id=rockdev.discovery_current_scanner_revision(),true)),
    'superseded',rockdev.discovery_candidate_is_superseded(c.id)),
  CASE WHEN coverage.state='REPLACED' THEN 0 ELSE greatest(0,least(1,fields.raw_score+coalesce(r.score_adjustment,a.score_adjustment,c.score-fields.selected_raw_score,0))) END score,
  fields.modalities,o.presence,coalesce(o.revision,0) revision,
  coalesce(r.geology,a.geology,fields.geology) geology,
  jsonb_build_object('decision','NO_VETO','reasonCodes',jsonb_build_array('GEOLOGY_SCREENED_BEFORE_SCAN'),'evidenceIds','[]'::jsonb,'scoreContribution',0) geological_gate,
  coalesce(to_jsonb(r.exclusion_reasons),to_jsonb(a.exclusion_reasons),fields.exclusion_reasons)
    ||CASE WHEN coverage.state='EXCLUDED' THEN '["LATEST_SCAN_POLICY_EXCLUSION"]'::jsonb ELSE '[]'::jsonb END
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
      c.kind='LOW_CLIFF' AND c.engine IN ('GEOMETRY','POINT_CLOUD_V1') AND fields.has_base
      AND (fields.metrics->>'heightMetres')::double precision BETWEEN 2 AND 10
      AND (fields.metrics->>'faceSlopeDegrees')::double precision >=45
      AND (fields.metrics->>'baseMeanSlopeDegrees')::double precision <=10
      AND (fields.metrics->>'baseP90SlopeDegrees')::double precision <=15
      AND (fields.metrics->>'baseMaxStepMetres')::double precision <=0.5,false)
  ) OR coalesce(coverage.state='EXCLUDED',false) excluded
FROM policy fields JOIN rockdev.discovery_candidates c ON c.id=fields.id
JOIN rockdev.discovery_scanner_revisions scanner ON scanner.id=fields.revision_id
LEFT JOIN rockdev.discovery_candidate_coverage coverage ON coverage.candidate_id=c.id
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
ALTER FUNCTION rockdev.discovery_candidate_base_read(uuid[]) RESET jit;

CREATE OR REPLACE FUNCTION rockdev.discovery_effective_candidate_read(p_object_ids uuid[] DEFAULT NULL)
RETURNS TABLE(id uuid,object_id uuid,job_id uuid,kind text,modality text,engine text,source_id text,source_sha256 text,
 location public.geometry,footprint public.geometry,created_at timestamptz,payload jsonb,score double precision,
 modalities text[],presence text,revision integer,geology jsonb,geological_gate jsonb,exclusion_reasons jsonb,excluded boolean)
LANGUAGE sql STABLE SECURITY INVOKER SET jit=off AS $$
 SELECT c.id,c.object_id,c.job_id,c.kind,c.modality,c.engine,c.source_id,c.source_sha256,c.location,c.footprint,c.created_at,c.payload,
  CASE WHEN c.payload->>'scanFreshness'='NOT_REDETECTED' THEN 0 WHEN c.engine='POINT_CLOUD_V1' THEN rockdev.discovery_point_rank(c.payload,c.kind,c.score) ELSE c.score END,
  c.modalities,c.presence,c.revision,c.geology,c.geological_gate,c.exclusion_reasons,c.excluded
 FROM rockdev.discovery_effective_candidate_read_before_point_learning(p_object_ids) c
$$;

DO $$ DECLARE reader text; BEGIN
 FOREACH reader IN ARRAY ARRAY['rockdev_api','rockdev_map_pack_worker','rockdev_operator','rockdev_mergin_worker'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=reader) THEN
   EXECUTE format('GRANT SELECT ON rockdev.discovery_scan_resolutions,rockdev.discovery_candidate_coverage,rockdev.discovery_exclusion_features,rockdev.geographic_search_snapshots,rockdev.discovery_current_evidence,rockdev.discovery_effective_observations,rockdev.discovery_observations,rockdev.discovery_boulder_changes,rockdev.discovery_object_assessments,rockdev.discovery_context_assessments,rockdev.discovery_context_epochs,rockdev.discovery_candidates,rockdev.discovery_jobs,rockdev.discovery_objects,rockdev.discovery_model_activations,rockdev.discovery_candidate_removals,rockdev.discovery_boulder_links,rockdev.discovery_place_reviews,rockdev.boulders TO %I',reader);
   EXECUTE format('GRANT EXECUTE ON FUNCTION rockdev.discovery_evidence_generation(jsonb),rockdev.discovery_current_evidence_read(uuid[]),rockdev.discovery_candidate_base_read(uuid[]) TO %I',reader);
  END IF;
 END LOOP;
END $$;
