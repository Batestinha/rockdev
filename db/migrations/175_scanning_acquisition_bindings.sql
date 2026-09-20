-- A revision freezes its acquisition plan, as well as its already registered
-- sources. Coordinates alone must not authorize a different survey plan.
CREATE FUNCTION rockdev.scanning_acquisition_allowed(x integer,y integer,plan uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL)
   THEN rockdev.scanning_acquisition_allowed(x,y)
   WHEN EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND paused) THEN false
   ELSE EXISTS(SELECT 1 FROM rockdev.scanning_manual_cells m JOIN rockdev.scanning_manual_batches b ON b.id=m.request_id
     WHERE b.inputs->>'acquisitionPlanId'=$3::text AND m.state IN ('PENDING','BLOCKED') AND NOT (m.mask->>'fullyExcluded')::boolean
       AND m.cell_x BETWEEN floor(x*8000.0/512)::int AND ceil((x+1)*8000.0/512)::int-1
       AND m.cell_y BETWEEN floor(y*8000.0/512)::int AND ceil((y+1)*8000.0/512)::int-1)
     OR EXISTS(SELECT 1 FROM rockdev.scanning_control c JOIN rockdev.scanning_plan_revisions r ON r.revision=c.revision
       JOIN rockdev.scanning_acquisition_frontier f ON f.revision=c.revision
       JOIN rockdev.scanning_stage_progress s ON s.execution_id=c.execution_id AND s.stage_id=f.stage_id
       WHERE r.inputs->>'acquisitionPlanId'=$3::text AND f.cell_x=x AND f.cell_y=y AND s.state='ACTIVE'
         AND NOT c.paused AND rockdev.discovery_automatic_scanning()) END
$$;
CREATE OR REPLACE FUNCTION rockdev.discovery_acquisition_advances_geography(a rockdev.national_acquisition_cells) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL)
   THEN rockdev.discovery_legacy_acquisition_advances_geography(a)
   ELSE rockdev.scanning_acquisition_allowed(a.cell_x,a.cell_y,a.plan_id) AND NOT EXISTS(
     SELECT 1 FROM rockdev.discovery_jobs j WHERE j.territory='MAINLAND' AND j.kind IN ('SCAN','REGISTER_SOURCE','PUBLISH_MAP_LAYERS')
       AND j.state IN ('QUEUED','RUNNING') AND (j.state='RUNNING' OR j.retry_after<=clock_timestamp())
       AND rockdev.scanning_job_allowed(j)) END
$$;
CREATE OR REPLACE FUNCTION rockdev.scanning_job_allowed(j rockdev.discovery_jobs) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE parent rockdev.discovery_jobs;
BEGIN
 IF j.territory<>'MAINLAND' OR NOT EXISTS(SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL) THEN RETURN true;END IF;
 IF j.kind='PUBLISH_MAP_LAYERS' THEN
   SELECT * INTO parent FROM rockdev.discovery_jobs WHERE id=(j.payload->>'scanJobId')::uuid;
   RETURN parent.id IS NOT NULL AND rockdev.scanning_publication_allowed(parent);
 ELSIF j.kind='REFRESH_PRIORITIES' THEN RETURN false;
 ELSIF j.kind IN ('TRAIN','EVALUATE') THEN RETURN true;END IF;
 IF EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND paused) THEN RETURN false;END IF;
 IF j.kind='REGISTER_SOURCE' THEN
   RETURN coalesce((SELECT rockdev.scanning_acquisition_allowed(a.cell_x,a.cell_y,a.plan_id)
     FROM rockdev.national_acquisition_cells a WHERE a.id::text=j.payload->>'cellId'),false);
 ELSIF j.kind='SCAN' THEN RETURN rockdev.scanning_scan_selected(j.payload);END IF;
 RETURN false;
END $$;
CREATE TABLE rockdev.scanning_acquisition_decisions (
 acquisition_cell_id uuid NOT NULL REFERENCES rockdev.national_acquisition_cells(id),
 execution_id uuid NOT NULL REFERENCES rockdev.scanning_executions(id),decision_sha256 text NOT NULL,
 decision jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(acquisition_cell_id,execution_id,decision_sha256)
);
CREATE TRIGGER scanning_acquisition_decisions_immutable BEFORE UPDATE OR DELETE ON rockdev.scanning_acquisition_decisions
 FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER scanning_acquisition_decisions_no_truncate BEFORE TRUNCATE ON rockdev.scanning_acquisition_decisions
 FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
REVOKE ALL ON FUNCTION rockdev.scanning_acquisition_allowed(integer,integer,uuid) FROM PUBLIC;
REVOKE ALL ON rockdev.scanning_acquisition_decisions FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
 GRANT EXECUTE ON FUNCTION rockdev.scanning_acquisition_allowed(integer,integer,uuid) TO rockdev_api;
 GRANT SELECT,INSERT ON rockdev.scanning_acquisition_decisions TO rockdev_api;
END IF;END $$;
