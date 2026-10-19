-- Proposed edits of existing OpenStreetMap objects (tags, node positions, way
-- node lists, deletions). Each follows the same review, approval, publish and
-- reconcile states as path bundles; events are immutable history.
CREATE TABLE rockdev.osm_object_edits(
 id uuid PRIMARY KEY,origin text NOT NULL CHECK(origin IN('https://www.openstreetmap.org','https://master.apis.dev.openstreetmap.org')),
 revision bigint NOT NULL CHECK(revision>0),element_type text NOT NULL CHECK(element_type IN('node','way')),element_id bigint NOT NULL CHECK(element_id>0),
 payload jsonb NOT NULL CHECK(octet_length(payload::text)<=8388608 AND payload->>'id'=id::text AND (payload->>'revision')::bigint=revision),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE INDEX osm_object_edits_element ON rockdev.osm_object_edits(origin,element_type,element_id);
CREATE TABLE rockdev.osm_object_edit_events(
 sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,edit_id uuid NOT NULL REFERENCES rockdev.osm_object_edits(id),
 actor_user_id uuid NOT NULL,action text NOT NULL,payload jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE TRIGGER osm_object_edit_events_immutable BEFORE UPDATE OR DELETE ON rockdev.osm_object_edit_events FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER osm_object_edit_events_no_truncate BEFORE TRUNCATE ON rockdev.osm_object_edit_events FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();
REVOKE ALL ON rockdev.osm_object_edits,rockdev.osm_object_edit_events FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE ON rockdev.osm_object_edits TO rockdev_api;
GRANT SELECT,INSERT ON rockdev.osm_object_edit_events TO rockdev_api;
GRANT USAGE,SELECT ON SEQUENCE rockdev.osm_object_edit_events_sequence_seq TO rockdev_api;
