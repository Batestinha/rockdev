-- New immutable receipts authorize activation; they do not rewrite historical scans.
CREATE TRIGGER water_snapshot_immutable BEFORE UPDATE OR DELETE ON rockdev.discovery_water_snapshots
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER water_snapshot_no_truncate BEFORE TRUNCATE ON rockdev.discovery_water_snapshots
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TABLE rockdev.national_raw_holds (
  id uuid PRIMARY KEY,sha256 text NOT NULL REFERENCES rockdev.national_raw_cache(sha256),
  owner text NOT NULL CHECK(length(owner) BETWEEN 1 AND 200),reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),expires_at timestamptz,released_at timestamptz,
  CHECK(expires_at IS NULL OR expires_at>created_at),CHECK(released_at IS NULL OR released_at>=created_at)
);
CREATE INDEX national_raw_active_holds ON rockdev.national_raw_holds(sha256) WHERE released_at IS NULL;
CREATE TABLE rockdev.discovery_point_quality_receipts (
  sha256 text PRIMARY KEY CHECK(sha256 ~ '^[a-f0-9]{64}$'),receipt jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK((receipt->>'contract'='topomare.rockdev.point-cloud-quality.v1' AND receipt->>'engine'='POINT_CLOUD_V1') IS TRUE)
);
CREATE TRIGGER point_quality_immutable BEFORE UPDATE OR DELETE ON rockdev.discovery_point_quality_receipts
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER point_quality_no_truncate BEFORE TRUNCATE ON rockdev.discovery_point_quality_receipts
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE FUNCTION rockdev.activate_point_cloud_policy(quality_sha text,worker_image text,water_id text)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE quality jsonb;kind text;partition text;metrics jsonb;previous_plan rockdev.national_acquisition_plans;new_plan uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:scanning-plan',0));
  PERFORM singleton FROM rockdev.scanning_control FOR UPDATE;
  IF EXISTS(SELECT 1 FROM rockdev.discovery_jobs WHERE state='RUNNING') THEN
    RAISE EXCEPTION 'WORKER_BOUNDARY_REQUIRED: wait for running discovery leases to complete';
  END IF;
  SELECT receipt INTO quality FROM rockdev.discovery_point_quality_receipts WHERE sha256=quality_sha;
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
    activation_receipt=jsonb_build_object('qualitySha256',quality_sha,'workerImageDigest',worker_image,'waterSnapshotId',water_id)
    WHERE singleton AND engine='LEGACY';
  IF NOT FOUND AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_processing_policy WHERE engine='POINT_CLOUD_V1'
    AND activation_receipt->>'qualitySha256'=quality_sha AND activation_receipt->>'waterSnapshotId'=water_id) THEN
    RAISE EXCEPTION 'POINT_POLICY_CONFLICT: activation is already bound to different immutable evidence';
  END IF;
END $$;
REVOKE ALL ON rockdev.national_raw_holds,rockdev.discovery_point_quality_receipts FROM PUBLIC;
REVOKE ALL ON FUNCTION rockdev.activate_point_cloud_policy(text,text,text) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT ON rockdev.national_raw_holds,rockdev.discovery_point_quality_receipts TO rockdev_api;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_operator') THEN
    GRANT SELECT,INSERT,UPDATE ON rockdev.national_raw_holds TO rockdev_operator;
    GRANT SELECT,INSERT ON rockdev.discovery_point_quality_receipts TO rockdev_operator;
    GRANT EXECUTE ON FUNCTION rockdev.activate_point_cloud_policy(text,text,text) TO rockdev_operator;
    -- Policy writes must go through the checked activation function. Its owner
    -- executes this reviewed cutover; the application has no activation grant.
    REVOKE UPDATE ON rockdev.discovery_processing_policy FROM rockdev_operator;
  END IF;
END $$;
ALTER FUNCTION rockdev.activate_point_cloud_policy(text,text,text) SECURITY DEFINER;
