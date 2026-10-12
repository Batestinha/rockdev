BEGIN;
SET LOCAL statement_timeout='15s';
CREATE TEMP TABLE browser_hold_checks(name text,passed boolean);
DO $$ DECLARE catalog uuid:=gen_random_uuid(); preview uuid:=gen_random_uuid(); job uuid:=gen_random_uuid();
  actor uuid:=gen_random_uuid(); hold uuid:=gen_random_uuid(); sha text:=repeat('9',64); failed boolean;
  observed timestamptz:=clock_timestamp(); g geometry:=ST_MakeEnvelope(-9.42,38.7,-9.41,38.71,4326);
BEGIN
  INSERT INTO rockdev.dgt_catalog_snapshots(id,mutation_id,request_sha256,observed_at,catalog_sha256,normalized_catalog,submitted_by_service)
    VALUES(catalog,catalog,sha,observed,sha,'{}','rockdev.dgt.worker');
  INSERT INTO rockdev.dgt_acquisition_preview_requests(id,mutation_id,actor_user_id,request_sha256,geometry,collection_keys)
    VALUES(preview,preview,actor,sha,g,'["LIDAR_LAZ"]');
  INSERT INTO rockdev.dgt_acquisition_previews(id,mutation_id,actor_user_id,request_sha256,geometry,polygon_area_square_metres,envelope_area_square_metres,
    collection_keys,catalog_snapshot_id,catalog_sha256,policy_set_sha256,inventory_sha256,estimated_bytes,created_at,expires_at)
    VALUES(preview,preview,actor,sha,g,1000,1000,'["LIDAR_LAZ"]',catalog,sha,sha,sha,100,observed,observed+interval '60 minutes');
  INSERT INTO rockdev.dgt_acquisition_jobs(id,preview_id,confirmation_mutation_id,actor_user_id,request_sha256,inventory_sha256,credential_version,policy_set_sha256,agent_image_digest)
    VALUES(job,preview,job,actor,sha,sha,1,sha,'sha256:'||sha);
  INSERT INTO rockdev.dgt_acquisition_receipts(id,job_id,schema_version,contract,receipt,receipt_sha256,total_bytes,completed_at)
    VALUES(gen_random_uuid(),job,2,'topomare.rockdev.dgt-cdd-acquisition.v2','{}',sha,100,observed);
  INSERT INTO rockdev.national_raw_cache(sha256,byte_size,acquisition_job_id) VALUES(sha,100,job);
  INSERT INTO rockdev.national_raw_holds(id,sha256,owner,reason) VALUES(hold,sha,'browser-fixture','retain reviewed source');
  INSERT INTO browser_hold_checks VALUES('available-source-hold-admitted',EXISTS(SELECT 1 FROM rockdev.national_raw_holds WHERE id=hold));
  failed:=false;BEGIN
    UPDATE rockdev.national_raw_holds SET owner='another-task' WHERE id=hold;
  EXCEPTION WHEN OTHERS THEN failed:=SQLERRM LIKE 'RAW_HOLD_IMMUTABLE:%';END;
  INSERT INTO browser_hold_checks VALUES('hold-ownership-immutable',failed);
  UPDATE rockdev.national_raw_holds SET released_at=clock_timestamp() WHERE id=hold;
  failed:=false;BEGIN
    UPDATE rockdev.national_raw_holds SET released_at=NULL WHERE id=hold;
  EXCEPTION WHEN OTHERS THEN failed:=SQLERRM LIKE 'RAW_HOLD_IMMUTABLE:%';END;
  INSERT INTO browser_hold_checks VALUES('released-hold-cannot-be-reopened',failed);
  UPDATE rockdev.national_raw_cache SET eviction_id=gen_random_uuid() WHERE sha256=sha;
  failed:=false;BEGIN
    INSERT INTO rockdev.national_raw_holds(id,sha256,owner,reason) VALUES(gen_random_uuid(),sha,'browser-fixture','late hold');
  EXCEPTION WHEN OTHERS THEN failed:=SQLERRM LIKE 'RAW_HOLD_INPUT_UNAVAILABLE:%';END;
  INSERT INTO browser_hold_checks VALUES('in-flight-deletion-rejects-new-hold',failed);
  UPDATE rockdev.national_raw_cache SET eviction_id=NULL,present=false WHERE sha256=sha;
  failed:=false;BEGIN
    INSERT INTO rockdev.national_raw_holds(id,sha256,owner,reason) VALUES(gen_random_uuid(),sha,'browser-fixture','missing original');
  EXCEPTION WHEN OTHERS THEN failed:=SQLERRM LIKE 'RAW_HOLD_INPUT_UNAVAILABLE:%';END;
  INSERT INTO browser_hold_checks VALUES('absent-source-requires-reacquisition',failed);
END $$;
SELECT jsonb_agg(jsonb_build_object('name',name,'passed',passed) ORDER BY name) FROM browser_hold_checks;
ROLLBACK;
