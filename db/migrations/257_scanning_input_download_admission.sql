-- Download checks are prerequisites, not failed detector attempts. Preserve an
-- already running lease while other work requests checks of shared source bytes.
ALTER FUNCTION rockdev.scanning_job_allowed(rockdev.discovery_jobs) RENAME TO scanning_job_allowed_v256;
CREATE FUNCTION rockdev.scanning_job_selected(j rockdev.discovery_jobs) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT rockdev.scanning_job_allowed_v256(j)
$$;
CREATE FUNCTION rockdev.scanning_job_allowed(j rockdev.discovery_jobs) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT rockdev.scanning_job_selected(j) AND
   (j.state='RUNNING' OR j.kind NOT IN ('REGISTER_SOURCE','SCAN') OR NOT EXISTS(
     SELECT 1 FROM rockdev.national_raw_cache raw WHERE
       (NOT raw.present OR raw.reacquisition_id IS NOT NULL OR raw.eviction_id IS NOT NULL)
       AND raw.sha256 IN (SELECT asset->>'sha256' FROM jsonb_array_elements(
         CASE WHEN j.kind='REGISTER_SOURCE' THEN j.payload->'receipt'->'objects'
           ELSE j.payload->'terrain'->'source'->'assets' END) asset)))
$$;
-- Waiting input downloads still occupy their admitted place in the backlog.
CREATE OR REPLACE FUNCTION rockdev.discovery_acquisition_advances_geography(a rockdev.national_acquisition_cells) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL)
   THEN rockdev.discovery_legacy_acquisition_advances_geography(a)
   ELSE rockdev.scanning_acquisition_allowed(a.cell_x,a.cell_y,a.plan_id) AND NOT EXISTS(
     SELECT 1 FROM rockdev.discovery_jobs j WHERE j.territory='MAINLAND' AND j.kind IN ('SCAN','REGISTER_SOURCE','PUBLISH_MAP_LAYERS')
       AND j.state IN ('QUEUED','RUNNING') AND (j.state='RUNNING' OR j.retry_after<=clock_timestamp())
       AND rockdev.scanning_job_selected(j)) END
$$;
REVOKE ALL ON FUNCTION rockdev.scanning_job_allowed(rockdev.discovery_jobs),rockdev.scanning_job_selected(rockdev.discovery_jobs) FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
 GRANT EXECUTE ON FUNCTION rockdev.scanning_job_allowed(rockdev.discovery_jobs),rockdev.scanning_job_selected(rockdev.discovery_jobs) TO rockdev_api;
END IF;END $$;
