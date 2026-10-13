-- Native LAZ acquisition is larger than the raster plan it replaced. Retain
-- that original authorization and append a separately receipted allowance.
CREATE TABLE rockdev.national_acquisition_budget_amendments (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 plan_id uuid NOT NULL REFERENCES rockdev.national_acquisition_plans(id),
 maximum_download_bytes bigint NOT NULL CHECK(maximum_download_bytes BETWEEN 1073741824 AND 137438953472),
 receipt_sha256 text NOT NULL UNIQUE CHECK(receipt_sha256 ~ '^[a-f0-9]{64}$'),
 receipt jsonb NOT NULL,recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX acquisition_budget_latest ON rockdev.national_acquisition_budget_amendments(plan_id,id DESC);
CREATE TRIGGER acquisition_budget_immutable BEFORE UPDATE OR DELETE ON rockdev.national_acquisition_budget_amendments
 FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER acquisition_budget_no_truncate BEFORE TRUNCATE ON rockdev.national_acquisition_budget_amendments
 FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();

CREATE FUNCTION rockdev.amend_point_cloud_download_budget(plan uuid,previous_bytes bigint,maximum_bytes bigint,release_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE original rockdev.national_acquisition_plans;current_bytes bigint;proof jsonb;hash text;cell uuid;woken integer:=0;
BEGIN
 IF release_id IS NULL OR release_id !~ '^[a-z0-9][a-z0-9._-]{2,127}$'
   OR maximum_bytes IS NULL OR maximum_bytes NOT BETWEEN 1073741824 AND 137438953472
   OR previous_bytes IS NULL OR maximum_bytes<=previous_bytes THEN
  RAISE EXCEPTION 'DOWNLOAD_BUDGET_INVALID: provide a bounded increase and retained release identity';
 END IF;
 -- Serialize against both confirmation and other amendments. An already
 -- confirmed download keeps its immutable inventory and authorization event.
 PERFORM pg_advisory_xact_lock(hashtextextended('national-acquisition-advance',0));
 SELECT * INTO original FROM rockdev.national_acquisition_plans WHERE id=plan;
 IF original.id IS NULL OR original.configuration->>'engine' IS DISTINCT FROM 'POINT_CLOUD_V1' THEN
  RAISE EXCEPTION 'POINT_CLOUD_PLAN_REQUIRED: raster plans cannot use this allowance';
 END IF;
 proof:=jsonb_build_object('contract','topomare.rockdev.point-download-budget.v1','engine','POINT_CLOUD_V1',
  'planId',plan,'originalRequestSha256',original.request_sha256,'previousMaximumBytes',previous_bytes,
  'maximumDownloadBytes',maximum_bytes,'releaseId',release_id);
 hash:=encode(sha256(convert_to(proof::text,'UTF8')),'hex');
 IF EXISTS(SELECT 1 FROM rockdev.national_acquisition_budget_amendments WHERE receipt_sha256=hash) THEN
  RETURN jsonb_build_object('receiptSha256',hash,'replayed',true,'woken',0);
 END IF;
 SELECT coalesce((SELECT maximum_download_bytes FROM rockdev.national_acquisition_budget_amendments
  WHERE plan_id=plan ORDER BY id DESC LIMIT 1),(original.configuration->>'maximumDownloadBytes')::bigint) INTO current_bytes;
 IF current_bytes IS DISTINCT FROM previous_bytes THEN
  RAISE EXCEPTION 'DOWNLOAD_BUDGET_CONFLICT: the retained allowance has changed';
 END IF;
 INSERT INTO rockdev.national_acquisition_budget_amendments(plan_id,maximum_download_bytes,receipt_sha256,receipt)
  VALUES(plan,maximum_bytes,hash,proof);
 -- Wake only current, authorized requests stalled by this exact limit. Other
 -- failures, completed cells and provider jobs remain untouched.
 FOR cell IN UPDATE rockdev.national_acquisition_cells SET state='QUEUED',preview_id=NULL,
  failure_code=NULL,retry_after='epoch',lease_id=NULL,lease_until=NULL,updated_at=clock_timestamp()
  WHERE plan_id=plan AND state IN ('QUEUED','PREVIEW','FAILED') AND failure_code='download_budget'
   AND acquisition_job_id IS NULL AND rockdev.scanning_acquisition_allowed(cell_x,cell_y,plan_id)
  RETURNING id LOOP
  INSERT INTO rockdev.national_acquisition_events(id,cell_id,event,evidence,evidence_sha256)
   VALUES(gen_random_uuid(),cell,'DOWNLOAD_BUDGET_AMENDED',proof,hash);
  woken:=woken+1;
 END LOOP;
 RETURN jsonb_build_object('receiptSha256',hash,'replayed',false,'woken',woken);
END $$;
REVOKE ALL ON rockdev.national_acquisition_budget_amendments FROM PUBLIC;
REVOKE ALL ON FUNCTION rockdev.amend_point_cloud_download_budget(uuid,bigint,bigint,text) FROM PUBLIC;
GRANT SELECT ON rockdev.national_acquisition_budget_amendments TO rockdev_api,rockdev_operator;
GRANT EXECUTE ON FUNCTION rockdev.amend_point_cloud_download_budget(uuid,bigint,bigint,text) TO rockdev_operator;
