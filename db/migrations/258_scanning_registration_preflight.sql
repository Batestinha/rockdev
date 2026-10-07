-- Bind one input preflight to each immutable registration job, including work
-- queued before download admission existed. A repeated maintenance pass must
-- not restart verification of already acknowledged inputs.
CREATE TABLE rockdev.discovery_registration_input_preparations (
  job_id uuid PRIMARY KEY REFERENCES rockdev.discovery_jobs(id),
  work_sha256 text NOT NULL CHECK(work_sha256 ~ '^[a-f0-9]{64}$'),
  prepared_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER discovery_registration_preparation_immutable BEFORE UPDATE OR DELETE
  ON rockdev.discovery_registration_input_preparations FOR EACH ROW
  EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER discovery_registration_preparation_no_truncate BEFORE TRUNCATE
  ON rockdev.discovery_registration_input_preparations FOR EACH STATEMENT
  EXECUTE FUNCTION rockdev.national_immutable_record();
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
  GRANT SELECT,INSERT ON rockdev.discovery_registration_input_preparations TO rockdev_api;
END IF;END $$;
