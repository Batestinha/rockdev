-- Owner lines reference the same physical sections as the Trails editor.
CREATE TABLE rockdev.climbing_trail_bindings (
 record_id text NOT NULL REFERENCES rockdev.climbing_cache(id) ON DELETE CASCADE,
 segment_id uuid NOT NULL, PRIMARY KEY (record_id,segment_id)
);
CREATE INDEX climbing_trail_bindings_segment ON rockdev.climbing_trail_bindings(segment_id);
CREATE TABLE rockdev.climbing_trail_updates (
 record_id text PRIMARY KEY REFERENCES rockdev.climbing_cache(id) ON DELETE CASCADE,
 generation bigint NOT NULL DEFAULT 1
);
CREATE FUNCTION rockdev.queue_climbing_trail_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO rockdev.climbing_trail_updates(record_id)
    SELECT record_id FROM rockdev.climbing_trail_bindings WHERE segment_id=NEW.segment_id
    ON CONFLICT(record_id) DO UPDATE SET generation=rockdev.climbing_trail_updates.generation+1;
  RETURN NEW;
END $$;
CREATE TRIGGER climbing_trail_revision AFTER UPDATE OF revision,superseded_by ON rockdev.path_network_sections
 FOR EACH ROW WHEN (OLD.revision IS DISTINCT FROM NEW.revision OR OLD.superseded_by IS DISTINCT FROM NEW.superseded_by)
 EXECUTE FUNCTION rockdev.queue_climbing_trail_update();
DO $$ DECLARE role text; BEGIN
  FOREACH role IN ARRAY ARRAY['rockdev_api','rockdev_operator'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role) THEN
      EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON rockdev.climbing_trail_bindings,rockdev.climbing_trail_updates TO %I',role);
    END IF;
  END LOOP;
END $$;
