CREATE TABLE rockdev.discovery_scan_control (
  territory text PRIMARY KEY REFERENCES rockdev.national_processing_control(territory),
  automatic_scanning boolean NOT NULL DEFAULT true,updated_by uuid,updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO rockdev.discovery_scan_control(territory) VALUES('MAINLAND');
CREATE TABLE rockdev.discovery_manual_scan_commands (
  id uuid PRIMARY KEY,actor_user_id uuid NOT NULL,request_sha256 text NOT NULL,
  request jsonb NOT NULL,response jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER discovery_manual_command_immutable BEFORE UPDATE OR DELETE ON rockdev.discovery_manual_scan_commands
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER discovery_manual_command_no_truncate BEFORE TRUNCATE ON rockdev.discovery_manual_scan_commands
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TABLE rockdev.discovery_manual_scan_cells (
  cell_x integer NOT NULL,cell_y integer NOT NULL,request_id uuid NOT NULL REFERENCES rockdev.discovery_manual_scan_commands(id),
  state text NOT NULL CHECK(state IN ('WAITING_DATA','QUEUED','RUNNING','COMPLETED','SKIPPED','NO_DATA','NEEDS_ATTENTION')),
  reason text,requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(cell_x,cell_y)
);
CREATE INDEX discovery_manual_pending ON rockdev.discovery_manual_scan_cells(requested_at)
  WHERE state IN ('WAITING_DATA','QUEUED','RUNNING');

CREATE TABLE rockdev.discovery_manual_scan_work (
  request_id uuid NOT NULL REFERENCES rockdev.discovery_manual_scan_commands(id),cell_x integer NOT NULL,cell_y integer NOT NULL,
  job_id uuid NOT NULL REFERENCES rockdev.discovery_jobs(id),PRIMARY KEY(request_id,job_id)
);
CREATE INDEX discovery_manual_work_job ON rockdev.discovery_manual_scan_work(job_id);
CREATE TRIGGER discovery_manual_work_immutable BEFORE UPDATE OR DELETE ON rockdev.discovery_manual_scan_work
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER discovery_manual_work_no_truncate BEFORE TRUNCATE ON rockdev.discovery_manual_scan_work
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();

CREATE FUNCTION rockdev.discovery_automatic_scanning() RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT coalesce((SELECT automatic_scanning FROM rockdev.discovery_scan_control WHERE territory='MAINLAND'),true)
$$;
CREATE FUNCTION rockdev.discovery_manual_acquisition(x integer,y integer) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT EXISTS(SELECT 1 FROM rockdev.discovery_manual_scan_cells m WHERE m.state IN ('WAITING_DATA','QUEUED','RUNNING')
    AND m.cell_x*512<(x+1)*8000 AND (m.cell_x+1)*512>x*8000 AND m.cell_y*512<(y+1)*8000 AND (m.cell_y+1)*512>y*8000)
$$;
CREATE FUNCTION rockdev.discovery_manual_job(j rockdev.discovery_jobs) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT CASE WHEN j.kind='SCAN' THEN EXISTS(SELECT 1 FROM rockdev.discovery_manual_scan_cells m
    JOIN rockdev.discovery_manual_scan_work w ON w.request_id=m.request_id AND w.cell_x=m.cell_x AND w.cell_y=m.cell_y
    WHERE m.state IN ('WAITING_DATA','QUEUED','RUNNING') AND w.job_id=j.id)
  WHEN j.kind='REGISTER_SOURCE' THEN EXISTS(SELECT 1 FROM rockdev.national_acquisition_cells c
    WHERE c.id::text=j.payload->>'cellId' AND rockdev.discovery_manual_acquisition(c.cell_x,c.cell_y)) ELSE false END
$$;
REVOKE ALL ON FUNCTION rockdev.discovery_automatic_scanning(),rockdev.discovery_manual_acquisition(integer,integer),
  rockdev.discovery_manual_job(rockdev.discovery_jobs) FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
  GRANT SELECT,UPDATE ON rockdev.discovery_scan_control TO rockdev_api;
  GRANT SELECT,INSERT ON rockdev.discovery_manual_scan_commands,rockdev.discovery_manual_scan_work TO rockdev_api;
  GRANT SELECT,INSERT,UPDATE ON rockdev.discovery_manual_scan_cells TO rockdev_api;
  GRANT EXECUTE ON FUNCTION rockdev.discovery_automatic_scanning(),rockdev.discovery_manual_acquisition(integer,integer),
    rockdev.discovery_manual_job(rockdev.discovery_jobs) TO rockdev_api;
END IF;END $$;
