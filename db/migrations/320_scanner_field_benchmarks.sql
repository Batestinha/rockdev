-- Shadow evaluations use the existing bounded evaluation lane. Their native
-- receipts cannot publish candidates or supersede discovery coverage.
CREATE TABLE rockdev.scanner_field_benchmarks (
  id uuid PRIMARY KEY,
  manifest_sha256 text NOT NULL UNIQUE CHECK(manifest_sha256 ~ '^[a-f0-9]{64}$'),
  manifest jsonb NOT NULL,
  recorded_by uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER scanner_field_benchmarks_immutable BEFORE UPDATE OR DELETE ON rockdev.scanner_field_benchmarks
  FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER scanner_field_benchmarks_no_truncate BEFORE TRUNCATE ON rockdev.scanner_field_benchmarks
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT ON rockdev.scanner_field_benchmarks TO rockdev_api;
  END IF;
END $$;
CREATE OR REPLACE FUNCTION rockdev.discovery_scanner_job_active(j rockdev.discovery_jobs) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT coalesce(CASE j.kind
 WHEN 'SCAN' THEN j.payload ? 'terrain' AND NOT (j.payload ? 'imagery') AND NOT (coalesce(j.payload->'models','{}') ? 'visual')
   AND (j.state IN ('COMPLETED','NO_DATA') OR (SELECT engine FROM rockdev.discovery_processing_policy WHERE singleton)<>'POINT_CLOUD_V1'
     OR (j.payload#>>'{terrain,source,format}'='LAS_LAZ' AND j.payload#>>'{configuration,engine}'='POINT_CLOUD_V1'
       AND j.payload#>>'{terrain,scanPolicyMask,version}'='mandatory-exclusion-v2' AND NOT (coalesce(j.payload->'models','{}') ? 'lidar')))
 WHEN 'TRAIN' THEN j.payload->'snapshot'->>'modality'='LIDAR' AND (j.state='COMPLETED' OR (SELECT engine FROM rockdev.discovery_processing_policy WHERE singleton)<>'POINT_CLOUD_V1')
 WHEN 'EVALUATE' THEN (j.payload->>'contract'='rockdev.scanner-shadow-evaluation.v1' AND j.payload#>>'{scan,terrain,source,format}'='LAS_LAZ' AND j.payload#>>'{scan,detectors,shadow}'='true') OR (j.payload->'snapshot'->>'modality'='LIDAR' AND (j.state='COMPLETED' OR (SELECT engine FROM rockdev.discovery_processing_policy WHERE singleton)<>'POINT_CLOUD_V1'))
 WHEN 'PUBLISH_MAP_LAYERS' THEN false
 WHEN 'REGISTER_SOURCE' THEN EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(j.payload->'receipt'->'objects','[]')) o
   WHERE o->>'gdalProfile' IN ('DGT_MDT_50CM_GEOTIFF_V1','DGT_LAZ_14_V1'))
 ELSE true END,false)
$$;

-- The active detector set is itself a scanner revision. Old receipts remain
-- readable; new requests cannot silently reuse a different set of detectors.
CREATE OR REPLACE FUNCTION rockdev.discovery_current_scanner_revision() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT CASE WHEN EXISTS(SELECT 1 FROM rockdev.current_scanner_detector_activations WHERE enabled)
 THEN 'modular:'||encode(sha256(convert_to((SELECT jsonb_agg(jsonb_build_array(detector,qualification_sha256) ORDER BY detector)::text
   FROM rockdev.current_scanner_detector_activations WHERE enabled),'UTF8')),'hex')
 ELSE (SELECT coalesce(p.activation_receipt->>'scannerRevision',b.receipt->>'implementationSha256',q.receipt->>'implementationSha256')
   FROM rockdev.discovery_processing_policy p LEFT JOIN rockdev.discovery_point_bootstrap_receipts b
   ON b.sha256=p.activation_receipt->>'qualitySha256' LEFT JOIN rockdev.discovery_point_quality_receipts q
   ON q.sha256=p.activation_receipt->>'qualitySha256' WHERE p.singleton AND p.engine='POINT_CLOUD_V1') END
$$;
CREATE FUNCTION rockdev.register_modular_scanner_revision() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE proof jsonb;algorithm text;
BEGIN
 SELECT jsonb_object_agg(a.detector,a.qualification_sha256),min(q.algorithm_sha256) INTO proof,algorithm
 FROM rockdev.current_scanner_detector_activations a JOIN rockdev.scanner_detector_qualifications q
 ON q.receipt_sha256=a.qualification_sha256 WHERE a.enabled;
 IF proof IS NOT NULL THEN
  IF (SELECT count(DISTINCT q.algorithm_sha256) FROM rockdev.current_scanner_detector_activations a
    JOIN rockdev.scanner_detector_qualifications q ON q.receipt_sha256=a.qualification_sha256 WHERE a.enabled)>1
   THEN RAISE EXCEPTION 'Active detectors require one retained native implementation'; END IF;
  INSERT INTO rockdev.discovery_scanner_revisions(id,engine,label,implementation_sha256,first_seen_at,provenance)
   VALUES(rockdev.discovery_current_scanner_revision(),'POINT_CLOUD_V1','Climbing features',algorithm,NEW.activated_at,
     jsonb_build_object('policy','modular-climbing-features-v1','qualification',proof)) ON CONFLICT DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER register_modular_scanner_revision AFTER INSERT ON rockdev.scanner_detector_activations
 FOR EACH ROW EXECUTE FUNCTION rockdev.register_modular_scanner_revision();
REVOKE ALL ON FUNCTION rockdev.register_modular_scanner_revision() FROM PUBLIC;
ALTER FUNCTION rockdev.scanning_payload_compatible(jsonb,jsonb,jsonb) RENAME TO scanning_payload_compatible_v319;
CREATE FUNCTION rockdev.scanning_payload_compatible(payload jsonb,inputs jsonb,mask jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT rockdev.scanning_payload_compatible_v319(payload,inputs,mask)
   AND coalesce(payload->'detectors','null')=coalesce(inputs->'detectors','null')
$$;
REVOKE ALL ON FUNCTION rockdev.scanning_payload_compatible(jsonb,jsonb,jsonb) FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
  GRANT EXECUTE ON FUNCTION rockdev.scanning_payload_compatible(jsonb,jsonb,jsonb) TO rockdev_api;
 END IF;
END $$;
