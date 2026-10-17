-- Reusable, pinned sections. Existing approach receipts and geometry are untouched.
CREATE TABLE rockdev.path_segment_revisions(
 segment_id uuid NOT NULL,revision bigint NOT NULL CHECK(revision>0),payload jsonb NOT NULL CHECK(octet_length(payload::text)<=8388608),
 payload_sha256 text NOT NULL CHECK(payload_sha256~'^[0-9a-f]{64}$'),actor_user_id uuid NOT NULL,mutation_id uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(segment_id,revision));
CREATE TABLE rockdev.path_segment_uses(
 owner_kind text NOT NULL CHECK(owner_kind IN('TRAIL','APPROACH')),owner_id uuid NOT NULL,owner_revision bigint NOT NULL,
 segment_id uuid NOT NULL,segment_revision bigint NOT NULL,
 PRIMARY KEY(owner_kind,owner_id,owner_revision,segment_id,segment_revision),
 FOREIGN KEY(segment_id,segment_revision) REFERENCES rockdev.path_segment_revisions(segment_id,revision));
CREATE INDEX path_segment_uses_segment ON rockdev.path_segment_uses(segment_id,segment_revision);
CREATE TABLE rockdev.osm_sources(
 source_id text NOT NULL,edition text NOT NULL,revision bigint NOT NULL CHECK(revision>0),
 permission text NOT NULL CHECK(permission IN('ALLOWED','UNKNOWN','BLOCKED')),permission_reference text NOT NULL,
 actor_user_id uuid,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(source_id,edition,revision));
INSERT INTO rockdev.osm_sources(source_id,edition,revision,permission,permission_reference) VALUES
 ('own-gps','original',1,'ALLOWED','Original GPS observations; contributor must own and release the selected geometry.'),
 ('own-survey','original',1,'ALLOWED','Original on-site observations; contributor must own and release the selected facts.'),
 ('google-photorealistic','current',1,'BLOCKED','https://www.openstreetmap.org/copyright');
CREATE TABLE rockdev.osm_candidates(
 id uuid PRIMARY KEY,feature_key text NOT NULL,revision bigint NOT NULL CHECK(revision>0),payload jsonb NOT NULL CHECK(octet_length(payload::text)<=8388608),
 state text NOT NULL CHECK(state IN('NEEDS_EVIDENCE','READY','CHANGES_REQUESTED','APPROVED','PUBLISHING','UNCERTAIN','PUBLISHED')),
 approval_sha256 text,changeset_id text,updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),UNIQUE(feature_key));
CREATE TABLE rockdev.osm_candidate_events(
 candidate_id uuid NOT NULL REFERENCES rockdev.osm_candidates(id),sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 actor_user_id uuid NOT NULL,action text NOT NULL,payload jsonb NOT NULL CHECK(octet_length(payload::text)<=16777216),created_at timestamptz NOT NULL DEFAULT clock_timestamp());
DO $$ DECLARE item text; BEGIN
 FOREACH item IN ARRAY ARRAY['path_segment_revisions','path_segment_uses','osm_sources','osm_candidate_events'] LOOP
  EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change()',item||'_immutable',item);
  EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change()',item||'_no_truncate',item);
 END LOOP;
END $$;
REVOKE ALL ON rockdev.path_segment_revisions,rockdev.path_segment_uses,rockdev.osm_sources,rockdev.osm_candidates,rockdev.osm_candidate_events FROM PUBLIC;
GRANT SELECT,INSERT ON rockdev.path_segment_revisions,rockdev.path_segment_uses,rockdev.osm_sources,rockdev.osm_candidate_events TO rockdev_api;
GRANT SELECT,INSERT,UPDATE ON rockdev.osm_candidates TO rockdev_api;
GRANT USAGE,SELECT ON SEQUENCE rockdev.osm_candidate_events_sequence_seq TO rockdev_api;
