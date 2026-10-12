-- Community feedback bootstraps learning; it is not a fabricated accuracy receipt.
CREATE TABLE rockdev.discovery_point_bootstrap_receipts (
  sha256 text PRIMARY KEY CHECK(sha256 ~ '^[a-f0-9]{64}$'),receipt jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK((receipt->>'contract'='topomare.rockdev.point-cloud-bootstrap.v1'
    AND receipt->>'engine'='POINT_CLOUD_V1' AND receipt->>'accuracy'='NOT_ESTABLISHED'
    AND receipt->>'workerImageDigest' ~ '^sha256:[a-f0-9]{64}$'
    AND receipt->>'implementationSha256' ~ '^[a-f0-9]{64}$') IS TRUE)
);
CREATE TRIGGER point_bootstrap_immutable BEFORE UPDATE OR DELETE ON rockdev.discovery_point_bootstrap_receipts
 FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER point_bootstrap_no_truncate BEFORE TRUNCATE ON rockdev.discovery_point_bootstrap_receipts
 FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE OR REPLACE FUNCTION rockdev.activate_point_cloud_policy(quality_sha text,worker_image text,water_id text)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE quality jsonb;kind text;partition text;metrics jsonb;previous_plan rockdev.national_acquisition_plans;new_plan uuid;bootstrap boolean:=false;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:scanning-plan',0));
  PERFORM singleton FROM rockdev.scanning_control FOR UPDATE;
  IF EXISTS(SELECT 1 FROM rockdev.discovery_jobs WHERE state='RUNNING') THEN
    RAISE EXCEPTION 'WORKER_BOUNDARY_REQUIRED: wait for running discovery leases to complete';
  END IF;
  SELECT receipt INTO quality FROM rockdev.discovery_point_quality_receipts WHERE sha256=quality_sha;
  IF quality IS NULL THEN
    SELECT receipt INTO quality FROM rockdev.discovery_point_bootstrap_receipts WHERE sha256=quality_sha;
    bootstrap:=true;
    IF quality IS NULL OR quality->>'workerImageDigest' IS DISTINCT FROM worker_image
      OR quality->>'accuracy' IS DISTINCT FROM 'NOT_ESTABLISHED'
      OR quality->>'implementationSha256' !~ '^[a-f0-9]{64}$' THEN
      RAISE EXCEPTION 'POINT_BOOTSTRAP_REQUIRED: retain a provisional point-cloud release receipt';
    END IF;
  ELSE
  IF quality IS NULL OR quality->>'workerImageDigest' IS DISTINCT FROM worker_image OR quality->>'accepted' IS DISTINCT FROM 'true'
    OR quality->>'geographicallyDisjoint' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'POINT_QUALITY_REQUIRED: retain a passing evaluation for this worker image';
  END IF;
  FOREACH kind IN ARRAY ARRAY['BOULDER','LOW_CLIFF','CLIFF_TO_APRON'] LOOP
    metrics:=quality->'classes'->kind;
    IF metrics IS NULL OR coalesce((metrics->>'positives')::int,0)<100 OR coalesce((metrics->>'negatives')::int,0)<50
      OR coalesce((metrics->>'positiveGroups')::int,0)<5 THEN
      RAISE EXCEPTION 'POINT_GROUND_TRUTH_REQUIRED: each class needs 100 positives, 50 negatives and 5 positive geographic groups';
    END IF;
    FOREACH partition IN ARRAY ARRAY['VALIDATION','TEST'] LOOP
      metrics:=quality->'classes'->kind->'partitions'->partition;
      IF metrics IS NULL OR coalesce((metrics->>'precision')::float,0)<0.9 OR coalesce((metrics->>'recall')::float,0)<0.8
        OR coalesce((metrics->>'positives')::int,0)<1 OR coalesce((metrics->>'negatives')::int,0)<1 THEN
        RAISE EXCEPTION 'POINT_ACCURACY_REQUIRED: each held-out partition and class must pass 90%% precision and 80%% recall';
      END IF;
    END LOOP;
  END LOOP;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM rockdev.discovery_water_snapshots w JOIN rockdev.geographic_search_snapshots s USING(snapshot_id)
    WHERE w.snapshot_id=water_id AND s.active AND s.coverage->>'state'='READY' AND w.source_sha256=s.source_sha256
      AND 'MAINLAND'=ANY(w.territories)) THEN
    RAISE EXCEPTION 'WATER_SNAPSHOT_REQUIRED: import verified inland-water coverage before activation';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM rockdev.dgt_collection_policies WHERE collection_key='LIDAR_LAZ') THEN
    RAISE EXCEPTION 'LAZ_COLLECTION_REQUIRED: retain the reviewed native LAZ provider policy before activation';
  END IF;
  -- The old plan's completed downloads remain historical raster evidence.
  -- A new immutable plan prevents them being mistaken for acquired LAZ.
  SELECT * INTO previous_plan FROM rockdev.national_acquisition_plans ORDER BY created_at DESC,id LIMIT 1;
  IF previous_plan.id IS NULL THEN RAISE EXCEPTION 'ACQUISITION_PLAN_REQUIRED: configure mainland acquisition first'; END IF;
  IF previous_plan.configuration->>'engine' IS DISTINCT FROM 'POINT_CLOUD_V1' THEN
    new_plan:=gen_random_uuid();
    INSERT INTO rockdev.national_acquisition_plans(id,boundary_id,actor_user_id,request_sha256,configuration)
      VALUES(new_plan,previous_plan.boundary_id,previous_plan.actor_user_id,
        encode(sha256(convert_to('point-cloud-policy:'||quality_sha,'UTF8')),'hex'),
        previous_plan.configuration||jsonb_build_object('engine','POINT_CLOUD_V1','predecessorPlanId',previous_plan.id,'qualityReceiptSha256',quality_sha));
    INSERT INTO rockdev.national_acquisition_cells(id,plan_id,cell_x,cell_y)
      SELECT gen_random_uuid(),new_plan,cell_x,cell_y FROM rockdev.national_acquisition_cells WHERE plan_id=previous_plan.id;
  END IF;
  UPDATE rockdev.discovery_processing_policy SET engine='POINT_CLOUD_V1',activated_at=clock_timestamp(),
    activation_receipt=jsonb_build_object('qualitySha256',quality_sha,'workerImageDigest',worker_image,'waterSnapshotId',water_id,
      'qualification',CASE WHEN bootstrap THEN 'PROVISIONAL_COMMUNITY_LEARNING' ELSE 'FIELD_QUALIFIED' END)
    WHERE singleton AND (engine='LEGACY' OR NOT bootstrap
      AND activation_receipt->>'qualification'='PROVISIONAL_COMMUNITY_LEARNING'
      AND activation_receipt->>'workerImageDigest'=worker_image AND activation_receipt->>'waterSnapshotId'=water_id);
  IF NOT FOUND AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_processing_policy WHERE engine='POINT_CLOUD_V1'
    AND activation_receipt->>'qualitySha256'=quality_sha AND activation_receipt->>'waterSnapshotId'=water_id) THEN
    RAISE EXCEPTION 'POINT_POLICY_CONFLICT: activation is already bound to different immutable evidence';
  END IF;
  UPDATE rockdev.discovery_use_feedback SET state='QUEUED',updated_at=clock_timestamp() WHERE state IN ('APPLIED','HELD_OUT','WAITING_SOURCE');
END $$;
ALTER FUNCTION rockdev.activate_point_cloud_policy(text,text,text) SECURITY DEFINER;
REVOKE ALL ON rockdev.discovery_point_bootstrap_receipts FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
  GRANT SELECT ON rockdev.discovery_point_bootstrap_receipts TO rockdev_api;
 END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_operator') THEN
  GRANT SELECT,INSERT ON rockdev.discovery_point_bootstrap_receipts TO rockdev_operator;
 END IF;
END $$;
