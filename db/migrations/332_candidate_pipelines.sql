-- Candidates can come from pipelines other than the LiDAR scanner. Imported
-- records keep their own immutable snapshots and never claim scan evidence.
CREATE TABLE rockdev.candidate_pipelines (
  key text PRIMARY KEY CHECK(key ~ '^[A-Z][A-Z0-9_]{2,40}$'),
  label text NOT NULL,
  label_policy text NOT NULL CHECK(label_policy IN ('SCANNER','PRESENCE_VIA_SCANNER','NONE')),
  default_score double precision NOT NULL CHECK(default_score BETWEEN 0 AND 1),
  attribution text,
  enabled boolean NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO rockdev.candidate_pipelines(key,label,label_policy,default_score,attribution,enabled) VALUES
  ('LIDAR_SCANNER','LiDAR scanner','SCANNER',0.5,NULL,true),
  ('ESPELEO_PT','espeleoPT cave database','PRESENCE_VIA_SCANNER',0.45,'Dados: espeleoPT (espeleopt.com)',false),
  ('OSM_FEATURES','OpenStreetMap rock features','PRESENCE_VIA_SCANNER',0.35,'© OpenStreetMap contributors (ODbL)',false);
CREATE FUNCTION rockdev.candidate_pipeline_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP<>'UPDATE' OR NEW.key<>OLD.key OR NEW.label_policy<>OLD.label_policy THEN
    RAISE EXCEPTION 'candidate pipeline identity is immutable';
  END IF;
  IF NEW.key='LIDAR_SCANNER' AND NOT NEW.enabled THEN RAISE EXCEPTION 'the scanner pipeline is controlled by detector activation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER candidate_pipeline_guard BEFORE UPDATE OR DELETE ON rockdev.candidate_pipelines
  FOR EACH ROW EXECUTE FUNCTION rockdev.candidate_pipeline_guard();

CREATE TABLE rockdev.candidate_import_snapshots (
  id uuid PRIMARY KEY,
  pipeline text NOT NULL REFERENCES rockdev.candidate_pipelines(key) CHECK(pipeline<>'LIDAR_SCANNER'),
  source_sha256 text NOT NULL CHECK(source_sha256 ~ '^[a-f0-9]{64}$'),
  feature_count integer NOT NULL CHECK(feature_count>=0),
  receipt jsonb NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(pipeline,source_sha256)
);
-- Activation is an append-only log; the newest row per pipeline is current.
CREATE TABLE rockdev.candidate_import_activations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pipeline text NOT NULL REFERENCES rockdev.candidate_pipelines(key),
  snapshot_id uuid NOT NULL REFERENCES rockdev.candidate_import_snapshots(id),
  activated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX candidate_import_activation_current ON rockdev.candidate_import_activations(pipeline,id DESC);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['candidate_import_snapshots','candidate_import_activations'] LOOP
    EXECUTE format('CREATE TRIGGER immutable_record BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record()',t);
    EXECUTE format('CREATE TRIGGER immutable_truncate BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record()',t);
  END LOOP;
END $$;

ALTER TABLE rockdev.discovery_candidates
  ADD COLUMN pipeline text NOT NULL DEFAULT 'LIDAR_SCANNER' REFERENCES rockdev.candidate_pipelines(key),
  ADD COLUMN import_snapshot_id uuid REFERENCES rockdev.candidate_import_snapshots(id),
  ADD COLUMN source_record_key text,
  ALTER COLUMN job_id DROP NOT NULL,
  DROP CONSTRAINT discovery_candidates_modality_check,
  ADD CONSTRAINT discovery_candidates_modality_check CHECK(modality IN ('LIDAR','VISUAL','EXTERNAL')),
  ADD CONSTRAINT discovery_candidates_pipeline_origin CHECK(
    (pipeline='LIDAR_SCANNER' AND job_id IS NOT NULL AND import_snapshot_id IS NULL AND modality<>'EXTERNAL')
    OR (pipeline<>'LIDAR_SCANNER' AND job_id IS NULL AND import_snapshot_id IS NOT NULL AND source_record_key IS NOT NULL AND modality='EXTERNAL')),
  ADD CONSTRAINT discovery_candidates_import_record UNIQUE(import_snapshot_id,source_record_key);
CREATE INDEX discovery_candidate_import_location ON rockdev.discovery_candidates USING gist(location) WHERE pipeline<>'LIDAR_SCANNER';

-- Search-area subtype. Scanner areas carry exactly one detector; legacy
-- rockfall proposals are receiving terrain. Imported areas state their type.
CREATE FUNCTION rockdev.discovery_area_type(p_kind text,p_payload jsonb) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path=pg_catalog AS $$
  SELECT CASE
    WHEN p_kind='CLIFF_TO_APRON' THEN 'ROCKFALL_RECEIVING'
    WHEN p_kind='SCOUTING_AREA' THEN coalesce(CASE p_payload#>>'{detectionEvidence,detectors,0}'
      WHEN 'COMPLEX_CLUSTERS' THEN 'COMPLEX_CLUSTER'
      WHEN 'ROCKFALL_RECEIVING' THEN 'ROCKFALL_RECEIVING'
      WHEN 'WEATHERED_BEDROCK' THEN 'EXPOSED_BEDROCK' END,
      CASE WHEN p_payload->>'areaType' IN ('COMPLEX_CLUSTER','ROCKFALL_RECEIVING','EXPOSED_BEDROCK') THEN p_payload->>'areaType' END)
  END
$$;

-- Imported evidence: rows of each enabled pipeline's current snapshot.
-- Human-reviewed objects keep their newest earlier row when a later snapshot
-- drops the record, mirroring the scanner's human fallback.
CREATE FUNCTION rockdev.discovery_import_evidence_read(p_object_ids uuid[])
RETURNS SETOF rockdev.discovery_candidates LANGUAGE sql STABLE CALLED ON NULL INPUT SECURITY INVOKER AS $read$
WITH active AS (
  SELECT DISTINCT ON(a.pipeline) a.pipeline,a.snapshot_id FROM rockdev.candidate_import_activations a
  JOIN rockdev.candidate_pipelines p ON p.key=a.pipeline AND p.enabled ORDER BY a.pipeline,a.id DESC
), current_rows AS (
  SELECT c.* FROM rockdev.discovery_candidates c JOIN active a ON a.snapshot_id=c.import_snapshot_id AND a.pipeline=c.pipeline
  WHERE (p_object_ids IS NULL OR c.object_id=ANY(p_object_ids))
), human_objects AS (
  SELECT object_id FROM rockdev.discovery_observations
  UNION SELECT object_id FROM rockdev.discovery_reviewed_objects
), retained AS (
  SELECT DISTINCT ON(c.object_id,c.pipeline) c.* FROM rockdev.discovery_candidates c
  JOIN active a ON a.pipeline=c.pipeline JOIN human_objects h ON h.object_id=c.object_id
  WHERE c.pipeline<>'LIDAR_SCANNER' AND (p_object_ids IS NULL OR c.object_id=ANY(p_object_ids))
    AND NOT EXISTS(SELECT 1 FROM current_rows n WHERE n.object_id=c.object_id AND n.pipeline=c.pipeline)
  ORDER BY c.object_id,c.pipeline,c.created_at DESC,c.id DESC
)
SELECT r.* FROM (SELECT * FROM current_rows UNION ALL SELECT * FROM retained) r
WHERE NOT EXISTS(SELECT 1 FROM rockdev.discovery_candidate_removals removed WHERE removed.object_id=r.object_id)
$read$;

ALTER FUNCTION rockdev.discovery_current_evidence_read(uuid[]) RENAME TO discovery_scanner_evidence_read;
CREATE FUNCTION rockdev.discovery_current_evidence_read(p_object_ids uuid[])
RETURNS SETOF rockdev.discovery_candidates LANGUAGE sql STABLE CALLED ON NULL INPUT SECURITY INVOKER SET jit=off AS $read$
  SELECT * FROM rockdev.discovery_scanner_evidence_read(p_object_ids)
  UNION ALL SELECT * FROM rockdev.discovery_import_evidence_read(p_object_ids)
$read$;
CREATE OR REPLACE VIEW rockdev.discovery_current_evidence WITH (security_invoker=true) AS
 SELECT * FROM rockdev.discovery_current_evidence_read(NULL);

-- Fusion. Scanner evidence keeps its revision semantics and wins over imports
-- for the same object; imported-only objects have no scan freshness, revision
-- or height gate. Body otherwise follows 306.
CREATE OR REPLACE FUNCTION rockdev.discovery_candidate_base_read(p_object_ids uuid[] DEFAULT NULL)
RETURNS TABLE(id uuid,object_id uuid,job_id uuid,kind text,modality text,engine text,source_id text,source_sha256 text,
  location public.geometry,footprint public.geometry,created_at timestamptz,payload jsonb,score double precision,
  modalities text[],presence text,revision integer,geology jsonb,geological_gate jsonb,exclusion_reasons jsonb,excluded boolean)
LANGUAGE sql STABLE SECURITY INVOKER AS $read$
WITH current AS MATERIALIZED (
  SELECT id,object_id,engine,created_at,score,modality,job_id,pipeline,payload->>'score' raw_score
  FROM rockdev.discovery_current_evidence WHERE p_object_ids IS NULL
    AND (nullif(current_setting('rockdev.scanner_candidate',true),'') IS NULL OR object_id IS DISTINCT FROM (SELECT object_id FROM rockdev.discovery_candidates WHERE id=nullif(current_setting('rockdev.scanner_candidate',true),'')::uuid) OR id=nullif(current_setting('rockdev.scanner_candidate',true),'')::uuid)
  UNION ALL
  SELECT id,object_id,engine,created_at,score,modality,job_id,pipeline,payload->>'score' raw_score
  FROM rockdev.discovery_current_evidence_read(p_object_ids) WHERE p_object_ids IS NOT NULL
    AND (nullif(current_setting('rockdev.scanner_candidate',true),'') IS NULL OR object_id IS DISTINCT FROM (SELECT object_id FROM rockdev.discovery_candidates WHERE id=nullif(current_setting('rockdev.scanner_candidate',true),'')::uuid) OR id=nullif(current_setting('rockdev.scanner_candidate',true),'')::uuid)
), evidence AS MATERIALIZED (
  SELECT current.*,raw_score::double precision numeric_score,b.revision_id FROM current
  LEFT JOIN rockdev.discovery_scan_revision_bindings b ON b.job_id=current.job_id
  WHERE current.pipeline<>'LIDAR_SCANNER' OR b.revision_id IS NOT NULL
), scanned AS MATERIALIZED (
  SELECT DISTINCT object_id FROM evidence WHERE pipeline='LIDAR_SCANNER'
), imported AS MATERIALIZED (
  SELECT object_id,array_agg(DISTINCT pipeline ORDER BY pipeline) pipelines FROM evidence WHERE pipeline<>'LIDAR_SCANNER' GROUP BY object_id
), selected AS MATERIALIZED (
  SELECT object_id,revision_id,(array_agg(id ORDER BY (engine='POINT_CLOUD_V1') DESC,(engine='GEOMETRY') DESC,created_at DESC,score DESC,id DESC))[1] id,
    array_agg(DISTINCT modality) modalities,max(numeric_score) raw_score,bool_or(engine IN ('GEOMETRY','POINT_CLOUD_V1')) geometric_support
  FROM evidence e WHERE e.pipeline='LIDAR_SCANNER' OR NOT EXISTS(SELECT 1 FROM scanned s WHERE s.object_id=e.object_id)
  GROUP BY object_id,revision_id
), policy AS MATERIALIZED (
  SELECT s.object_id,s.revision_id,s.id,s.raw_score,s.geometric_support,
    CASE WHEN i.object_id IS NOT NULL AND NOT 'EXTERNAL'=ANY(s.modalities) THEN s.modalities||'EXTERNAL'::text ELSE s.modalities END modalities,
    coalesce(i.pipelines,'{}') import_pipelines,
    p.metrics,p.base<>'null'::jsonb has_base,p.geology,
    p."geologicalGate" geological_gate,p."exclusionReasons" exclusion_reasons,p.score selected_raw_score
  FROM selected s JOIN rockdev.discovery_candidates c ON c.id=s.id
  LEFT JOIN imported i ON i.object_id=s.object_id
  CROSS JOIN LATERAL jsonb_to_record(c.payload) p(score double precision,metrics jsonb,base jsonb,geology jsonb,"geologicalGate" jsonb,"exclusionReasons" jsonb)
)
SELECT c.id,c.object_id,c.job_id,coalesce(o.observation->>'kind',c.kind) kind,c.modality,c.engine,c.source_id,c.source_sha256,
  c.location,c.footprint,c.created_at,c.payload||jsonb_strip_nulls(jsonb_build_object('pipeline',c.pipeline,
    'areaType',rockdev.discovery_area_type(c.kind,c.payload),
    'importPipelines',CASE WHEN cardinality(fields.import_pipelines)>0 THEN to_jsonb(fields.import_pipelines) END))
  ||CASE WHEN c.pipeline='LIDAR_SCANNER' THEN jsonb_build_object('scanFreshness',
    CASE coverage.state WHEN 'REPLACED' THEN 'NOT_REDETECTED' WHEN 'STALE' THEN 'STALE' WHEN 'EXCLUDED' THEN 'POLICY_EXCLUDED' ELSE 'CURRENT' END,
    'scannerRevision',jsonb_build_object('id',scanner.id,'label',scanner.label,'engine',scanner.engine,'firstSeenAt',scanner.first_seen_at,
      'current',coalesce(scanner.id=rockdev.discovery_current_scanner_revision(),true)),
    'superseded',rockdev.discovery_candidate_is_superseded(c.id)) ELSE '{}'::jsonb END,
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
    c.pipeline='LIDAR_SCANNER' AND coalesce(o.observation->>'kind',c.kind)='LOW_CLIFF' AND NOT coalesce(
      c.kind='LOW_CLIFF' AND c.engine IN ('GEOMETRY','POINT_CLOUD_V1')
      AND (fields.metrics->>'heightMetres')::double precision BETWEEN 2 AND 10
      AND (fields.metrics->>'faceSlopeDegrees')::double precision >=45,false)
  ) OR coalesce(coverage.state='EXCLUDED',false) excluded
FROM policy fields JOIN rockdev.discovery_candidates c ON c.id=fields.id
LEFT JOIN rockdev.discovery_scanner_revisions scanner ON scanner.id=fields.revision_id
LEFT JOIN rockdev.discovery_candidate_coverage coverage ON coverage.candidate_id=c.id
LEFT JOIN rockdev.discovery_effective_observations o ON o.object_id=c.object_id
CROSS JOIN LATERAL(SELECT CASE WHEN jsonb_typeof(fields.metrics->'heightMetres')='number'
  THEN (fields.metrics->>'heightMetres')::numeric END height_metres) height
CROSS JOIN LATERAL(SELECT CASE WHEN c.pipeline<>'LIDAR_SCANNER' THEN NULL ELSE CASE coalesce(o.observation->>'kind',c.kind)
WHEN 'BOULDER' THEN CASE
  WHEN c.kind<>'BOULDER' OR height.height_metres IS NULL THEN 'BOULDER_HEIGHT_UNVERIFIED'
  WHEN height.height_metres<2 THEN 'BOULDER_HEIGHT_BELOW_MINIMUM'
  WHEN height.height_metres>10 THEN 'BOULDER_HEIGHT_ABOVE_MAXIMUM'
END
WHEN 'CLIFF_TO_APRON' THEN CASE
  WHEN c.kind<>'CLIFF_TO_APRON' OR height.height_metres IS NULL THEN 'APRON_SOURCE_HEIGHT_UNVERIFIED'
  WHEN height.height_metres<=20 THEN 'APRON_SOURCE_HEIGHT_NOT_ABOVE_ROCKFALL_MINIMUM'
END END END reason) height_gate
LEFT JOIN LATERAL(SELECT * FROM rockdev.discovery_object_assessments WHERE object_id=c.object_id AND observation_id=o.id ORDER BY created_at DESC,id DESC LIMIT 1) a ON true
LEFT JOIN rockdev.discovery_context_assessments r ON r.candidate_id=c.id AND r.observation_id IS NOT DISTINCT FROM o.id
  AND r.context_epoch=(SELECT epoch FROM rockdev.discovery_context_epochs ORDER BY epoch DESC LIMIT 1);
$read$;
ALTER FUNCTION rockdev.discovery_candidate_base_read(uuid[]) RESET jit;

-- Training-label provenance. Only scanner-evidenced objects can teach the
-- scanner; imported leads contribute presence only through co-located scanner
-- evidence and never contribute absence or missed-detection examples.
CREATE FUNCTION rockdev.discovery_object_label_policy(p_object_id uuid) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT CASE
    WHEN NOT EXISTS(SELECT 1 FROM rockdev.discovery_candidates WHERE object_id=p_object_id AND pipeline<>'LIDAR_SCANNER') THEN 'SCANNER'
    WHEN EXISTS(SELECT 1 FROM rockdev.discovery_candidates WHERE object_id=p_object_id AND pipeline='LIDAR_SCANNER') THEN 'PRESENCE_VIA_SCANNER'
    ELSE 'NONE' END
$$;

REVOKE ALL ON TABLE rockdev.candidate_pipelines,rockdev.candidate_import_snapshots,rockdev.candidate_import_activations FROM PUBLIC;
REVOKE ALL ON FUNCTION rockdev.candidate_pipeline_guard(),rockdev.discovery_area_type(text,jsonb),
  rockdev.discovery_import_evidence_read(uuid[]),rockdev.discovery_current_evidence_read(uuid[]),
  rockdev.discovery_scanner_evidence_read(uuid[]),rockdev.discovery_object_label_policy(uuid) FROM PUBLIC;
DO $$ DECLARE reader text; BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,UPDATE ON rockdev.candidate_pipelines TO rockdev_api;
    GRANT SELECT,INSERT ON rockdev.candidate_import_snapshots,rockdev.candidate_import_activations TO rockdev_api;
    GRANT USAGE,SELECT ON SEQUENCE rockdev.candidate_import_activations_id_seq TO rockdev_api;
    GRANT EXECUTE ON FUNCTION rockdev.discovery_object_label_policy(uuid) TO rockdev_api;
  END IF;
  FOREACH reader IN ARRAY ARRAY['rockdev_api','rockdev_map_pack_worker','rockdev_operator','rockdev_mergin_worker'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=reader) THEN
      EXECUTE format('GRANT SELECT ON rockdev.candidate_pipelines,rockdev.candidate_import_snapshots,rockdev.candidate_import_activations,rockdev.discovery_current_evidence TO %I',reader);
      EXECUTE format('GRANT EXECUTE ON FUNCTION rockdev.discovery_area_type(text,jsonb),rockdev.discovery_import_evidence_read(uuid[]),rockdev.discovery_current_evidence_read(uuid[]),rockdev.discovery_scanner_evidence_read(uuid[]),rockdev.discovery_candidate_base_read(uuid[]) TO %I',reader);
    END IF;
  END LOOP;
END $$;
