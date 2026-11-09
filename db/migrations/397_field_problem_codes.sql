-- Field codes for problems without a drawn topo line (2026-11-09, migration 397). The field-v5 GeoPackage requires
-- stable_code GLOB 'R[0-9][0-9][0-9]*'. Owner (Rockexplorer) problems and undrawn problems have no
-- topo_lines row, so the service projection sent their UUID instead and 780 problems never reached
-- field devices. They now take a code from the same allocator as topo lines, once, and keep it.
CREATE TABLE rockdev.field_problem_codes (
  problem_id text PRIMARY KEY CHECK (problem_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  stable_code text NOT NULL UNIQUE CHECK (stable_code ~ '^R[0-9]{3,}$')
    DEFAULT ('R' || lpad(nextval('rockdev.topo_line_code_sequence')::text, 6, '0')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER field_problem_codes_immutable BEFORE UPDATE OR DELETE ON rockdev.field_problem_codes
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER field_problem_codes_no_truncate BEFORE TRUNCATE ON rockdev.field_problem_codes
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
REVOKE ALL ON rockdev.field_problem_codes FROM PUBLIC;
GRANT SELECT, INSERT ON rockdev.field_problem_codes TO rockdev_api, rockdev_mergin_worker;
GRANT SELECT ON rockdev.field_problem_codes TO rockdev_operator;

-- The background-activity query (Offline maps / Mergin queue) reads the projection backlog as the API
-- role; without this grant the whole activity query failed (granted live 2026-11-09, made durable here).
GRANT SELECT ON rockdev.service_projection_dirty_v6 TO rockdev_api;
