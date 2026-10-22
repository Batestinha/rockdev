-- Source management and staged imports. Existing snapshots and activations remain immutable.
ALTER TABLE rockdev.candidate_pipelines ADD COLUMN reference_url text;
UPDATE rockdev.candidate_pipelines SET reference_url=CASE key
  WHEN 'ESPELEO_PT' THEN 'https://espeleopt.com/data/caves.kml'
  WHEN 'OSM_FEATURES' THEN 'https://download.geofabrik.de/europe/portugal-latest.osm.pbf' END;
CREATE TABLE rockdev.discovery_source_actions (
  request_id uuid PRIMARY KEY,actor_user_id uuid NOT NULL,action text NOT NULL,fingerprint text NOT NULL,
  result jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.discovery_import_inputs (
  id uuid PRIMARY KEY,pipeline text NOT NULL REFERENCES rockdev.candidate_pipelines(key),
  payload jsonb NOT NULL,created_by uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.discovery_import_jobs (
  id uuid PRIMARY KEY REFERENCES rockdev.discovery_import_inputs(id),pipeline text NOT NULL REFERENCES rockdev.candidate_pipelines(key),
  state text NOT NULL DEFAULT 'QUEUED' CHECK(state IN ('QUEUED','RUNNING','PREVIEW','ACTIVATING','ACTIVE','FAILED')),
  activation_requested boolean NOT NULL DEFAULT false,
  stage text NOT NULL DEFAULT 'Queued',processed integer NOT NULL DEFAULT 0,total integer,
  snapshot_id uuid REFERENCES rockdev.candidate_import_snapshots(id),preview jsonb,failure text,
  claim_token uuid,claim_until timestamptz,expected_revision integer NOT NULL,
  base_snapshot_id uuid,created_by uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX discovery_import_one_active ON rockdev.discovery_import_jobs(pipeline) WHERE state IN ('QUEUED','RUNNING','ACTIVATING');
CREATE TABLE rockdev.discovery_import_staging (
  snapshot_id uuid PRIMARY KEY REFERENCES rockdev.candidate_import_snapshots(id),record_count integer NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['discovery_source_actions','discovery_import_inputs','discovery_import_staging'] LOOP
    EXECUTE format('CREATE TRIGGER immutable_record BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record()',t);
    EXECUTE format('CREATE TRIGGER immutable_truncate BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record()',t);
  END LOOP;
END $$;
CREATE OR REPLACE FUNCTION rockdev.discovery_area_type(p_kind text,p_payload jsonb) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path=pg_catalog AS $$
  SELECT CASE WHEN p_kind='CLIFF_TO_APRON' THEN 'ROCKFALL_RECEIVING'
    WHEN p_kind='SCOUTING_AREA' THEN coalesce(CASE p_payload#>>'{detectionEvidence,detectors,0}'
      WHEN 'COMPLEX_CLUSTERS' THEN 'COMPLEX_CLUSTER' WHEN 'ROCKFALL_RECEIVING' THEN 'ROCKFALL_RECEIVING'
      WHEN 'WEATHERED_BEDROCK' THEN 'EXPOSED_BEDROCK' END,
      CASE WHEN p_payload->>'areaType' IN ('COMPLEX_CLUSTER','ROCKFALL_RECEIVING','EXPOSED_BEDROCK','UNCLASSIFIED') THEN p_payload->>'areaType' END) END
$$;
REVOKE ALL ON rockdev.discovery_source_actions,rockdev.discovery_import_inputs,rockdev.discovery_import_jobs,rockdev.discovery_import_staging FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT ON rockdev.discovery_source_actions,rockdev.discovery_import_inputs,rockdev.discovery_import_staging TO rockdev_api;
    GRANT SELECT,INSERT,UPDATE ON rockdev.discovery_import_jobs TO rockdev_api;
    GRANT INSERT ON rockdev.candidate_pipelines TO rockdev_api;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_operator') THEN
    GRANT SELECT,INSERT ON rockdev.discovery_source_actions,rockdev.discovery_import_inputs,rockdev.discovery_import_staging TO rockdev_operator;
    GRANT SELECT,INSERT,UPDATE ON rockdev.discovery_import_jobs TO rockdev_operator;
    GRANT UPDATE(revision) ON rockdev.candidate_pipelines TO rockdev_operator;
    GRANT SELECT,INSERT ON rockdev.candidate_import_snapshots,rockdev.candidate_import_activations,
      rockdev.discovery_candidates,rockdev.discovery_objects TO rockdev_operator;
    GRANT USAGE,SELECT ON SEQUENCE rockdev.candidate_import_activations_id_seq TO rockdev_operator;
    GRANT SELECT,INSERT,UPDATE ON rockdev.discovery_place_match_queue TO rockdev_operator;
    GRANT SELECT ON rockdev.discovery_effective_observations,rockdev.discovery_observations,
      rockdev.discovery_boulder_links,rockdev.discovery_reviewed_objects,rockdev.boulders,
      rockdev.geology_units,rockdev.geology_snapshots,rockdev.discovery_exclusion_features,
      rockdev.geographic_search_snapshots,rockdev.discovery_current_road_corridors,rockdev.discovery_current_road_corridor_packets,
      rockdev.discovery_road_corridors,rockdev.discovery_road_corridor_packets,rockdev.discovery_area_exclusions TO rockdev_operator;
  END IF;
END $$;

-- Reviewed evidence survives disabled or replaced sources. Unactivated staging is never a fallback.
CREATE OR REPLACE FUNCTION rockdev.discovery_import_evidence_read(p_object_ids uuid[])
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
  JOIN human_objects h ON h.object_id=c.object_id
  JOIN rockdev.candidate_import_snapshots imported ON imported.id=c.import_snapshot_id
    AND EXISTS(SELECT 1 FROM rockdev.candidate_import_activations activated WHERE activated.snapshot_id=imported.id)
  WHERE c.pipeline<>'LIDAR_SCANNER' AND (p_object_ids IS NULL OR c.object_id=ANY(p_object_ids))
    AND NOT EXISTS(SELECT 1 FROM current_rows n WHERE n.object_id=c.object_id AND n.pipeline=c.pipeline)
  ORDER BY c.object_id,c.pipeline,c.created_at DESC,c.id DESC
)
SELECT r.* FROM (SELECT * FROM current_rows UNION ALL SELECT * FROM retained) r
WHERE NOT EXISTS(SELECT 1 FROM rockdev.discovery_candidate_removals removed WHERE removed.object_id=r.object_id)
$read$;
