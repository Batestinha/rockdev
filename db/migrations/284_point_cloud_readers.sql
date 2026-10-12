-- Reader migration: activation is a separate, quality-gated worker boundary.
ALTER TABLE rockdev.discovery_scan_metrics ADD COLUMN measurement_kind text NOT NULL DEFAULT 'PIXELS' CHECK(measurement_kind IN ('PIXELS','POINTS'));
ALTER TABLE rockdev.discovery_scan_metrics DROP CONSTRAINT discovery_scan_metrics_total_core_pixels_check;
ALTER TABLE rockdev.discovery_scan_metrics ADD CONSTRAINT discovery_scan_metrics_total_core_pixels_check
 CHECK(valid_core_pixels<=total_core_pixels AND (total_core_pixels>0 OR measurement_kind='POINTS' AND total_core_pixels=0));
ALTER TABLE rockdev.dgt_collection_policies DROP CONSTRAINT dgt_collection_policies_collection_key_check;
ALTER TABLE rockdev.dgt_collection_policies ADD CONSTRAINT dgt_collection_policies_collection_key_check CHECK(collection_key IN ('MDT_50CM','ORTOS_2025','LIDAR_LAZ'));
ALTER TABLE rockdev.dgt_collection_policies DROP CONSTRAINT dgt_collection_policies_gdal_profile_check;
ALTER TABLE rockdev.dgt_collection_policies ADD CONSTRAINT dgt_collection_policies_gdal_profile_check CHECK(gdal_profile IN ('DGT_MDT_50CM_GEOTIFF_V1','DGT_ORTOS_2025_GEOTIFF_V1','DGT_LAZ_14_V1'));
ALTER TABLE rockdev.dgt_acquisition_item_validation_evidence DROP CONSTRAINT dgt_acquisition_item_validation_evidence_gdal_profile_check;
ALTER TABLE rockdev.dgt_acquisition_item_validation_evidence ADD CONSTRAINT dgt_acquisition_item_validation_evidence_gdal_profile_check CHECK(gdal_profile IN ('DGT_MDT_50CM_GEOTIFF_V1','DGT_ORTOS_2025_GEOTIFF_V1','DGT_LAZ_14_V1'));

ALTER FUNCTION rockdev.scanning_payload_compatible(jsonb,jsonb,jsonb) RENAME TO scanning_payload_compatible_v282;
CREATE FUNCTION rockdev.scanning_payload_compatible(payload jsonb,inputs jsonb,mask jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT rockdev.scanning_payload_compatible_v282(payload,inputs,mask) AND
   CASE WHEN inputs->>'engine'='POINT_CLOUD_V1' THEN coalesce(
     payload#>>'{terrain,source,format}'='LAS_LAZ' AND payload#>>'{configuration,engine}'='POINT_CLOUD_V1'
     AND payload#>>'{terrain,scanPolicyMask,version}'='mandatory-exclusion-v2'
     AND payload#>>'{terrain,scanPolicyMask,sha256}'=mask->>'sha256'
     AND NOT (coalesce(payload->'models','{}') ? 'lidar'),false) ELSE true END
$$;
CREATE OR REPLACE FUNCTION rockdev.discovery_scanner_job_active(j rockdev.discovery_jobs) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT coalesce(CASE j.kind
 WHEN 'SCAN' THEN j.payload ? 'terrain' AND NOT (j.payload ? 'imagery') AND NOT (coalesce(j.payload->'models','{}') ? 'visual')
   AND (j.state IN ('COMPLETED','NO_DATA') OR (SELECT engine FROM rockdev.discovery_processing_policy WHERE singleton)<>'POINT_CLOUD_V1'
     OR (j.payload#>>'{terrain,source,format}'='LAS_LAZ' AND j.payload#>>'{configuration,engine}'='POINT_CLOUD_V1'
       AND j.payload#>>'{terrain,scanPolicyMask,version}'='mandatory-exclusion-v2' AND NOT (coalesce(j.payload->'models','{}') ? 'lidar')))
 WHEN 'TRAIN' THEN j.payload->'snapshot'->>'modality'='LIDAR' AND (j.state='COMPLETED' OR (SELECT engine FROM rockdev.discovery_processing_policy WHERE singleton)<>'POINT_CLOUD_V1')
 WHEN 'EVALUATE' THEN j.payload->'snapshot'->>'modality'='LIDAR' AND (j.state='COMPLETED' OR (SELECT engine FROM rockdev.discovery_processing_policy WHERE singleton)<>'POINT_CLOUD_V1')
 WHEN 'PUBLISH_MAP_LAYERS' THEN false
 WHEN 'REGISTER_SOURCE' THEN EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(j.payload->'receipt'->'objects','[]')) o
   WHERE o->>'gdalProfile' IN ('DGT_MDT_50CM_GEOTIFF_V1','DGT_LAZ_14_V1'))
 ELSE true END,false)
$$;
CREATE OR REPLACE FUNCTION rockdev.discovery_lidar_only_admission() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.state IN ('QUEUED','RUNNING') AND NOT rockdev.discovery_scanner_job_active(NEW) THEN
   NEW.state:='CANCELLED';NEW.failure_code:='SCANNER_POLICY_REPLACED';
   NEW.lease_id:=NULL;NEW.lease_until:=NULL;NEW.runtime_progress:=NULL;NEW.finished_at:=clock_timestamp();
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.scanning_payload_compatible(jsonb,jsonb,jsonb) FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
 GRANT EXECUTE ON FUNCTION rockdev.scanning_payload_compatible(jsonb,jsonb,jsonb) TO rockdev_api;
END IF; END $$;

CREATE OR REPLACE FUNCTION rockdev.discovery_candidate_base_read(p_object_ids uuid[] DEFAULT NULL)
RETURNS TABLE(id uuid,object_id uuid,job_id uuid,kind text,modality text,engine text,source_id text,source_sha256 text,
  location public.geometry,footprint public.geometry,created_at timestamptz,payload jsonb,score double precision,
  modalities text[],presence text,revision integer,geology jsonb,geological_gate jsonb,exclusion_reasons jsonb,excluded boolean)
LANGUAGE sql STABLE SECURITY INVOKER AS $read$
WITH current AS MATERIALIZED (
  SELECT id,object_id,engine,created_at,score,modality,payload->>'score' raw_score
  FROM rockdev.discovery_current_evidence WHERE p_object_ids IS NULL
  UNION ALL
  SELECT id,object_id,engine,created_at,score,modality,payload->>'score' raw_score
  FROM rockdev.discovery_current_evidence_read(p_object_ids) WHERE p_object_ids IS NOT NULL
), evidence AS MATERIALIZED (
  SELECT id,object_id,engine,created_at,score,modality,raw_score::double precision raw_score FROM current
), selected AS MATERIALIZED (
  SELECT object_id,(array_agg(id ORDER BY (engine='POINT_CLOUD_V1') DESC,(engine='GEOMETRY') DESC,created_at DESC,score DESC,id DESC))[1] id,
    array_agg(DISTINCT modality) modalities,max(raw_score) raw_score,bool_or(engine IN ('GEOMETRY','POINT_CLOUD_V1')) geometric_support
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
      c.kind='LOW_CLIFF' AND c.engine IN ('GEOMETRY','POINT_CLOUD_V1') AND fields.has_base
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
ALTER FUNCTION rockdev.discovery_candidate_base_read(uuid[]) RESET jit;
