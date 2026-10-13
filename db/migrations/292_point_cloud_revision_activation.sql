-- A compatible provisional worker update must retain its predecessor and new
-- implementation binding. It cannot manufacture field qualification.
CREATE TABLE rockdev.discovery_point_policy_revisions (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 previous_receipt jsonb NOT NULL,activation_receipt jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER point_policy_revision_immutable BEFORE UPDATE OR DELETE ON rockdev.discovery_point_policy_revisions
 FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER point_policy_revision_no_truncate BEFORE TRUNCATE ON rockdev.discovery_point_policy_revisions
 FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE FUNCTION rockdev.activate_point_cloud_revision(quality_sha text,worker_image text,water_id text,previous_sha text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE previous jsonb;receipt jsonb;next_receipt jsonb;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:scanning-plan',0));
 PERFORM singleton FROM rockdev.scanning_control FOR UPDATE;
 IF EXISTS(SELECT 1 FROM rockdev.discovery_jobs WHERE state='RUNNING') OR
   NOT EXISTS(SELECT 1 FROM rockdev.scanning_control WHERE singleton AND paused) THEN
   RAISE EXCEPTION 'WORKER_BOUNDARY_REQUIRED: pause admission and finish active leases';
 END IF;
 SELECT activation_receipt INTO previous FROM rockdev.discovery_processing_policy WHERE singleton AND engine='POINT_CLOUD_V1' FOR UPDATE;
 SELECT r.receipt INTO receipt FROM rockdev.discovery_point_bootstrap_receipts r WHERE sha256=quality_sha;
 IF receipt IS NULL OR receipt->>'workerImageDigest' IS DISTINCT FROM worker_image OR receipt->>'accuracy' IS DISTINCT FROM 'NOT_ESTABLISHED'
   OR receipt->>'coverageVersion' IS DISTINCT FROM 'native-point-coverage-v1' THEN
   RAISE EXCEPTION 'POINT_BOOTSTRAP_REQUIRED: retain this revision implementation and coverage receipt';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM rockdev.discovery_water_snapshots w JOIN rockdev.geographic_search_snapshots s USING(snapshot_id)
   WHERE w.snapshot_id=water_id AND s.active AND s.coverage->>'state'='READY' AND w.source_sha256=s.source_sha256 AND 'MAINLAND'=ANY(w.territories)) THEN
   RAISE EXCEPTION 'WATER_SNAPSHOT_REQUIRED: retain verified current water coverage';
 END IF;
 next_receipt:=jsonb_build_object('qualitySha256',quality_sha,'workerImageDigest',worker_image,'waterSnapshotId',water_id,
   'qualification','PROVISIONAL_COMMUNITY_LEARNING','coverageVersion','native-point-coverage-v1','scannerRevision',receipt->>'implementationSha256');
 IF previous=next_receipt THEN RETURN; END IF;
 IF previous->>'qualitySha256' IS DISTINCT FROM previous_sha OR previous->>'qualification' IS DISTINCT FROM 'PROVISIONAL_COMMUNITY_LEARNING' THEN
   RAISE EXCEPTION 'POINT_POLICY_CONFLICT: provisional predecessor changed or field qualification requires a separate evaluation';
 END IF;
 INSERT INTO rockdev.discovery_scanner_revisions(id,engine,label,implementation_sha256,first_seen_at,provenance)
  VALUES(receipt->>'implementationSha256','POINT_CLOUD_V1','Point cloud',receipt->>'implementationSha256',clock_timestamp(),next_receipt) ON CONFLICT DO NOTHING;
 INSERT INTO rockdev.discovery_point_policy_revisions(previous_receipt,activation_receipt) VALUES(previous,next_receipt);
 UPDATE rockdev.discovery_processing_policy SET activated_at=clock_timestamp(),activation_receipt=next_receipt WHERE singleton;
END $$;
REVOKE ALL ON rockdev.discovery_point_policy_revisions FROM PUBLIC;
REVOKE ALL ON FUNCTION rockdev.activate_point_cloud_revision(text,text,text,text) FROM PUBLIC;
GRANT SELECT ON rockdev.discovery_point_policy_revisions TO rockdev_operator;
GRANT EXECUTE ON FUNCTION rockdev.activate_point_cloud_revision(text,text,text,text) TO rockdev_operator;
