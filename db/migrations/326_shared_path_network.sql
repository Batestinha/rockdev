-- Current physical paths are projections of immutable revisions. No IAM state.
ALTER TABLE rockdev.shared_approaches ALTER COLUMN parking_id DROP NOT NULL;
CREATE TABLE rockdev.path_network_sections(
 segment_id uuid PRIMARY KEY,revision bigint NOT NULL CHECK(revision>0),
 payload jsonb NOT NULL CHECK(octet_length(payload::text)<=8388608),
 geometry geometry(LineString,4326) NOT NULL,
 superseded_by uuid[] NOT NULL DEFAULT '{}',
 FOREIGN KEY(segment_id,revision) REFERENCES rockdev.path_segment_revisions(segment_id,revision));
CREATE INDEX path_network_sections_geometry ON rockdev.path_network_sections USING gist(geometry);
CREATE TABLE rockdev.path_network_nodes(
 node_id uuid PRIMARY KEY,coordinate jsonb NOT NULL CHECK(jsonb_array_length(coordinate)=2),
 revision bigint NOT NULL DEFAULT 1 CHECK(revision>0));
CREATE TABLE rockdev.path_network_mutations(
 mutation_id uuid PRIMARY KEY,actor_user_id uuid NOT NULL,request_sha256 text NOT NULL,
 request jsonb NOT NULL,response jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE TABLE rockdev.path_network_events(
 sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,mutation_id uuid NOT NULL,
 actor_user_id uuid NOT NULL,action text NOT NULL,payload jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE TABLE rockdev.path_osm_bindings(
 segment_id uuid NOT NULL,origin text NOT NULL CHECK(origin IN('https://www.openstreetmap.org','https://master.apis.dev.openstreetmap.org')),
 published_revision bigint NOT NULL,way_id bigint NOT NULL,way_version bigint NOT NULL,
 node_ids bigint[] NOT NULL,changeset_id text NOT NULL,publication jsonb NOT NULL,
 PRIMARY KEY(segment_id,origin));
CREATE TABLE rockdev.path_osm_snapshot_matches(
 release_id text NOT NULL,segment_id uuid NOT NULL,origin text NOT NULL,
 published_revision bigint NOT NULL,way_id bigint NOT NULL,way_version bigint NOT NULL,
 state text NOT NULL CHECK(state IN('VERIFIED','MISSING','CHANGED','LOCAL_CHANGES')),
 detail jsonb NOT NULL,PRIMARY KEY(release_id,segment_id,origin));
CREATE TABLE rockdev.osm_change_bundles(
 id uuid PRIMARY KEY,origin text NOT NULL,revision bigint NOT NULL,
 payload jsonb NOT NULL CHECK(octet_length(payload::text)<=8388608),updated_at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE TABLE rockdev.osm_change_bundle_events(
 sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,bundle_id uuid NOT NULL REFERENCES rockdev.osm_change_bundles(id),
 actor_user_id uuid NOT NULL,action text NOT NULL,payload jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp());
-- A topology projection can be added without rewriting retained source receipts.
INSERT INTO rockdev.path_network_sections(segment_id,revision,payload,geometry)
 SELECT segment_id,revision,payload||jsonb_build_object('topology',jsonb_build_object('nodeIds',(
   SELECT jsonb_agg((substr(h,1,12)||'5'||substr(h,14,3)||'8'||substr(h,18,15))::uuid ORDER BY i)
   FROM (SELECT i,md5(segment_id::text||':node:'||CASE WHEN i=jsonb_array_length(payload->'coordinates')-1 AND
    payload->'coordinates'->0=payload->'coordinates'->i THEN 0 ELSE i END::text) h
    FROM generate_series(0,jsonb_array_length(payload->'coordinates')-1) i) nodes))),
   ST_SetSRID(ST_GeomFromGeoJSON(jsonb_build_object('type','LineString','coordinates',payload->'coordinates')::text),4326)
 FROM (SELECT DISTINCT ON(segment_id) * FROM rockdev.path_segment_revisions ORDER BY segment_id,revision DESC) latest;
INSERT INTO rockdev.path_network_nodes(node_id,coordinate)
 SELECT DISTINCT ON(node_id) node_id,coordinate FROM (
  SELECT (s.payload->'topology'->'nodeIds'->>i)::uuid node_id,s.payload->'coordinates'->i coordinate
  FROM rockdev.path_network_sections s CROSS JOIN LATERAL generate_series(0,jsonb_array_length(s.payload->'coordinates')-1) i
 ) nodes ORDER BY node_id;
DO $$ DECLARE item text; BEGIN
 FOREACH item IN ARRAY ARRAY['path_network_mutations','path_network_events','path_osm_snapshot_matches','osm_change_bundle_events'] LOOP
  EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change()',item||'_immutable',item);
  EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change()',item||'_no_truncate',item);
 END LOOP;
END $$;
REVOKE ALL ON rockdev.path_network_sections,rockdev.path_network_nodes,rockdev.path_network_mutations,rockdev.path_network_events,
 rockdev.path_osm_bindings,rockdev.path_osm_snapshot_matches,rockdev.osm_change_bundles,rockdev.osm_change_bundle_events FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE ON rockdev.path_network_sections,rockdev.path_network_nodes,rockdev.path_osm_bindings,rockdev.osm_change_bundles TO rockdev_api;
GRANT SELECT,INSERT ON rockdev.path_network_mutations,rockdev.path_network_events,rockdev.path_osm_snapshot_matches,rockdev.osm_change_bundle_events TO rockdev_api;
GRANT USAGE,SELECT ON SEQUENCE rockdev.path_network_events_sequence_seq,rockdev.osm_change_bundle_events_sequence_seq TO rockdev_api;
INSERT INTO rockdev.osm_sources(source_id,edition,revision,permission,permission_reference) VALUES
 ('openstreetmap','https://www.openstreetmap.org',1,'ALLOWED','https://www.openstreetmap.org/copyright'),
 ('openstreetmap','https://master.apis.dev.openstreetmap.org',1,'ALLOWED','OSM sandbox data; may only be published to the same sandbox origin.');
