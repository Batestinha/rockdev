CREATE TABLE rockdev.national_map_pack_geology (
  pack_id uuid PRIMARY KEY REFERENCES rockdev.national_map_pack_requests(id),sha256 text NOT NULL,packet jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER national_map_pack_geology_immutable BEFORE UPDATE OR DELETE ON rockdev.national_map_pack_geology
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER national_map_pack_geology_no_truncate BEFORE TRUNCATE ON rockdev.national_map_pack_geology
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
REVOKE ALL ON rockdev.national_map_pack_geology FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN GRANT SELECT,INSERT ON rockdev.national_map_pack_geology TO rockdev_api;END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_map_pack_worker') THEN GRANT SELECT ON rockdev.national_map_pack_geology TO rockdev_map_pack_worker;END IF;
END $$;
