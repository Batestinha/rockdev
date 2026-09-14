CREATE TABLE rockdev.discovery_annotation_commands(
  id uuid PRIMARY KEY,
  actor_user_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[a-f0-9]{64}$'),
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER discovery_annotation_command_immutable BEFORE UPDATE OR DELETE ON rockdev.discovery_annotation_commands
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER discovery_annotation_command_no_truncate BEFORE TRUNCATE ON rockdev.discovery_annotation_commands
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT ON rockdev.discovery_annotation_commands TO rockdev_api;
  END IF;
END $$;
