CREATE TABLE rockdev.scanning_manual_administrative_skips (
 command_id uuid NOT NULL REFERENCES rockdev.scanning_commands(id),request_id uuid NOT NULL,
 cell_x integer NOT NULL,cell_y integer NOT NULL,reason text NOT NULL,
 PRIMARY KEY(command_id,cell_x,cell_y),FOREIGN KEY(request_id,cell_x,cell_y) REFERENCES rockdev.scanning_manual_cells(request_id,cell_x,cell_y)
);
CREATE TRIGGER scanning_manual_skips_immutable BEFORE UPDATE OR DELETE ON rockdev.scanning_manual_administrative_skips
 FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER scanning_manual_skips_no_truncate BEFORE TRUNCATE ON rockdev.scanning_manual_administrative_skips
 FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
REVOKE ALL ON rockdev.scanning_manual_administrative_skips FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
 GRANT SELECT,INSERT ON rockdev.scanning_manual_administrative_skips TO rockdev_api;
END IF;END $$;
-- A scan which already held a lease may finish publishing its retained result,
-- even when an administrator resolves its cell while it is running.
CREATE OR REPLACE FUNCTION rockdev.scanning_publication_allowed(j rockdev.discovery_jobs) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT NOT EXISTS(SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL)
   OR rockdev.scanning_scan_selected(j.payload)
   OR EXISTS(SELECT 1 FROM rockdev.scanning_job_decisions WHERE job_id=j.id)
$$;
