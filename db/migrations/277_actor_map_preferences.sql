-- Presentation preferences belong to Rockdev; actor UUIDs remain opaque Platform subjects.
CREATE TABLE rockdev.map_preference_events (
  actor_user_id uuid NOT NULL,
  mutation_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[0-9a-f]{64}$'),
  categories jsonb NOT NULL CHECK(jsonb_typeof(categories)='object'),
  accepted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(actor_user_id,mutation_id)
);
CREATE TABLE rockdev.map_poi_preferences (
  actor_user_id uuid NOT NULL,
  category text NOT NULL CHECK(category IN ('OUTDOORS','TRANSPORT','FACILITIES','FOOD','STAY','OTHER')),
  enabled boolean NOT NULL,
  mutation_id uuid NOT NULL,
  PRIMARY KEY(actor_user_id,category),
  FOREIGN KEY(actor_user_id,mutation_id) REFERENCES rockdev.map_preference_events(actor_user_id,mutation_id)
);
CREATE TRIGGER map_preference_events_immutable BEFORE UPDATE OR DELETE ON rockdev.map_preference_events
  FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER map_preference_events_no_truncate BEFORE TRUNCATE ON rockdev.map_preference_events
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
  GRANT SELECT,INSERT ON rockdev.map_preference_events TO rockdev_api;
  GRANT SELECT,INSERT,UPDATE ON rockdev.map_poi_preferences TO rockdev_api;
 END IF;
END $$;
