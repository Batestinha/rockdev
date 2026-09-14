ALTER TABLE rockdev.discovery_jobs DROP CONSTRAINT discovery_jobs_kind_check;
ALTER TABLE rockdev.discovery_jobs ADD CONSTRAINT discovery_jobs_kind_check CHECK(kind IN ('SCAN','TRAIN','EVALUATE','REGISTER_SOURCE'));
CREATE TABLE rockdev.discovery_source_acquisitions (
  manifest_sha256 text PRIMARY KEY REFERENCES rockdev.discovery_sources(manifest_sha256),
  acquisition_job_id uuid NOT NULL REFERENCES rockdev.dgt_acquisition_receipts(job_id),
  cell_id uuid NOT NULL REFERENCES rockdev.national_acquisition_cells(id),
  receipt_sha256 text NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER discovery_acquisition_immutable BEFORE UPDATE OR DELETE ON rockdev.discovery_source_acquisitions
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER discovery_acquisition_no_truncate BEFORE TRUNCATE ON rockdev.discovery_source_acquisitions
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
  GRANT SELECT,INSERT ON rockdev.discovery_source_acquisitions TO rockdev_api;
END IF; END $$;
