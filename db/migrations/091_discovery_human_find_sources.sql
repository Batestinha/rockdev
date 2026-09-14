CREATE TABLE rockdev.discovery_human_find_sources (
  boulder_id uuid NOT NULL REFERENCES rockdev.boulders(id),
  geometry_revision bigint NOT NULL,
  source_sha256 text NOT NULL REFERENCES rockdev.discovery_sources(manifest_sha256),
  object_id uuid NOT NULL REFERENCES rockdev.discovery_objects(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(boulder_id,geometry_revision,source_sha256)
);
CREATE TRIGGER discovery_human_find_sources_immutable BEFORE UPDATE OR DELETE ON rockdev.discovery_human_find_sources
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER discovery_human_find_sources_no_truncate BEFORE TRUNCATE ON rockdev.discovery_human_find_sources
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE INDEX discovery_jobs_payload_hash ON rockdev.discovery_jobs (md5(payload::text)) WHERE kind='SCAN';
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT ON rockdev.discovery_human_find_sources TO rockdev_api;
  END IF;
END $$;
