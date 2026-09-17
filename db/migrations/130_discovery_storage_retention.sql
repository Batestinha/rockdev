-- Physical scratch removal is separate from immutable results and provenance.
CREATE TABLE rockdev.discovery_storage_retention_events (
  operation_id uuid NOT NULL,
  action text NOT NULL CHECK(action IN ('AUTHORIZED','REMOVED')),
  scope text NOT NULL CHECK(scope IN ('DISCOVERY_SCRATCH','RETIRED_MAP_ARCHIVE')),
  object_key text NOT NULL CHECK(length(object_key) BETWEEN 1 AND 512),
  job_id uuid REFERENCES rockdev.discovery_jobs(id),
  evidence jsonb NOT NULL CHECK(jsonb_typeof(evidence)='object'),
  evidence_sha256 text NOT NULL CHECK(evidence_sha256 ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(operation_id,action)
);
CREATE INDEX discovery_storage_retention_object ON rockdev.discovery_storage_retention_events(scope,object_key,action);
CREATE TRIGGER discovery_storage_retention_immutable BEFORE UPDATE OR DELETE ON rockdev.discovery_storage_retention_events
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER discovery_storage_retention_no_truncate BEFORE TRUNCATE ON rockdev.discovery_storage_retention_events
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
  GRANT SELECT,INSERT ON rockdev.discovery_storage_retention_events TO rockdev_api;
END IF; END $$;
