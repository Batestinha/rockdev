CREATE TABLE rockdev.catalog_projection_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),generation bigint NOT NULL DEFAULT 1,
  captured_generation bigint NOT NULL DEFAULT 0,last_content_sha256 text,last_captured_at timestamptz
);
INSERT INTO rockdev.catalog_projection_state(singleton) VALUES(true);
CREATE TABLE rockdev.catalog_projection_snapshots (
  revision bigint PRIMARY KEY CHECK(revision>0),snapshot_id uuid NOT NULL UNIQUE,
  payload jsonb NOT NULL,sha256 text NOT NULL UNIQUE,created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.catalog_projection_outbox (
  revision bigint PRIMARY KEY REFERENCES rockdev.catalog_projection_snapshots(revision),attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),delivered_at timestamptz,last_error text,receipt jsonb
);
CREATE TRIGGER catalog_projection_snapshots_immutable BEFORE UPDATE OR DELETE ON rockdev.catalog_projection_snapshots
  FOR EACH ROW EXECUTE FUNCTION rockdev.protect_reviewed_fact_evidence();
CREATE TRIGGER catalog_projection_snapshots_no_truncate BEFORE TRUNCATE ON rockdev.catalog_projection_snapshots
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.protect_reviewed_fact_evidence();
CREATE FUNCTION rockdev.mark_catalog_projection_dirty() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN UPDATE rockdev.catalog_projection_state SET generation=generation+1 WHERE singleton; RETURN NULL; END $$;
REVOKE ALL ON FUNCTION rockdev.mark_catalog_projection_dirty() FROM PUBLIC;
DO $$ DECLARE name text; BEGIN
  FOREACH name IN ARRAY ARRAY['development_place_containers','boulders','subject_characteristics','photo_submissions','protected_photos','media_blobs',
    'drawing_documents','drawing_revisions','topo_lines','shared_approaches','shared_approach_owners','access_parkings','access_parking_place_links','sector_approach_preferences'] LOOP
    EXECUTE format('CREATE TRIGGER catalog_projection_changed AFTER INSERT OR UPDATE OR DELETE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.mark_catalog_projection_dirty()',name);
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,UPDATE ON rockdev.catalog_projection_state TO rockdev_api;
    GRANT SELECT,INSERT ON rockdev.catalog_projection_snapshots TO rockdev_api;
    GRANT SELECT,INSERT,UPDATE ON rockdev.catalog_projection_outbox TO rockdev_api;
  END IF;
END $$;
