-- Shadow qualification is independent of national discovery admission. It
-- still requires the original inputs, the bounded evaluation lane and its
-- own learning pause. Disabled modular detectors cannot publish queued work.
ALTER FUNCTION rockdev.discovery_scanner_job_active(rockdev.discovery_jobs) RENAME TO discovery_scanner_job_active_v321;
CREATE FUNCTION rockdev.discovery_scanner_job_active(j rockdev.discovery_jobs) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT rockdev.discovery_scanner_job_active_v321(j) AND
 CASE WHEN j.kind='SCAN' AND j.payload ? 'detectors' AND j.state IN('QUEUED','RUNNING') THEN
   j.payload#>>'{detectors,shadow}'='false' AND NOT EXISTS(
    SELECT 1 FROM jsonb_each_text(j.payload#>'{detectors,qualification}') d
    WHERE NOT EXISTS(SELECT 1 FROM rockdev.current_scanner_detector_activations a
     WHERE a.detector=d.key AND a.enabled AND a.qualification_sha256=d.value)) ELSE true END
$$;
ALTER FUNCTION rockdev.scanning_job_allowed(rockdev.discovery_jobs) RENAME TO scanning_job_allowed_v321;
CREATE FUNCTION rockdev.scanning_job_allowed(j rockdev.discovery_jobs) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT CASE WHEN j.kind='EVALUATE' AND j.payload->>'contract'='rockdev.scanner-shadow-evaluation.v1'
 THEN rockdev.discovery_scanner_job_active(j) AND NOT EXISTS(SELECT 1 FROM rockdev.national_raw_cache raw
  WHERE (NOT raw.present OR raw.reacquisition_id IS NOT NULL OR raw.eviction_id IS NOT NULL)
   AND j.payload#>'{scan,terrain,source,assets}' @> jsonb_build_array(jsonb_build_object('sha256',raw.sha256)))
 ELSE rockdev.scanning_job_allowed_v321(j) END
$$;
REVOKE ALL ON FUNCTION rockdev.discovery_scanner_job_active(rockdev.discovery_jobs),rockdev.scanning_job_allowed(rockdev.discovery_jobs) FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
  GRANT EXECUTE ON FUNCTION rockdev.discovery_scanner_job_active(rockdev.discovery_jobs),rockdev.scanning_job_allowed(rockdev.discovery_jobs) TO rockdev_api;
 END IF;
END $$;
