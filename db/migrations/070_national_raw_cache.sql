-- Evictable native bytes are separate from immutable source/run/field evidence.
CREATE TABLE rockdev.national_raw_cache (
  sha256 text PRIMARY KEY CHECK(sha256 ~ '^[a-f0-9]{64}$'), byte_size bigint NOT NULL CHECK(byte_size>0),
  acquisition_job_id uuid NOT NULL REFERENCES rockdev.dgt_acquisition_receipts(job_id),
  present boolean NOT NULL DEFAULT true, last_used_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  eviction_id uuid, reacquisition_id uuid, retry_after timestamptz NOT NULL DEFAULT 'epoch', lease_until timestamptz,
  CHECK(eviction_id IS NULL OR reacquisition_id IS NULL)
);
CREATE TABLE rockdev.national_raw_events (
  id uuid PRIMARY KEY, sha256 text NOT NULL REFERENCES rockdev.national_raw_cache(sha256),
  operation_id uuid NOT NULL, event text NOT NULL CHECK(event IN ('REGISTERED','EVICTION_AUTHORIZED','REMOVED','REACQUISITION_REQUESTED','REACQUIRED','RETRY')),
  evidence jsonb NOT NULL, evidence_sha256 text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(operation_id,event)
);
CREATE INDEX national_raw_lru ON rockdev.national_raw_cache(last_used_at) WHERE present;
CREATE TRIGGER national_raw_immutable BEFORE UPDATE OR DELETE ON rockdev.national_raw_events FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER national_no_truncate BEFORE TRUNCATE ON rockdev.national_raw_events FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
  GRANT SELECT,INSERT,UPDATE ON rockdev.national_raw_cache TO rockdev_api;
  GRANT SELECT,INSERT ON rockdev.national_raw_events TO rockdev_api;
END IF; END $$;
