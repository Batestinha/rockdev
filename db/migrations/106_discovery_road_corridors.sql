-- Inferred road corridors are review context, separate from verified mapped
-- surfaces and geology. Their source binding never alters the search snapshot.
CREATE TABLE rockdev.discovery_road_corridor_packets (
  packet_sha256 text PRIMARY KEY CHECK(packet_sha256 ~ '^[a-f0-9]{64}$'),
  geographic_snapshot_id text NOT NULL REFERENCES rockdev.geographic_search_snapshots(snapshot_id),
  scope_sha256 text NOT NULL CHECK(scope_sha256 ~ '^[a-f0-9]{64}$'),
  source_sha256 text NOT NULL CHECK(source_sha256 ~ '^[a-f0-9]{64}$'),
  feature_count integer NOT NULL CHECK(feature_count BETWEEN 0 AND 500000),
  manifest jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX discovery_road_corridor_packet_scope ON rockdev.discovery_road_corridor_packets(geographic_snapshot_id,scope_sha256,created_at DESC,packet_sha256 DESC);
CREATE TABLE rockdev.discovery_road_corridors (
  packet_sha256 text NOT NULL REFERENCES rockdev.discovery_road_corridor_packets(packet_sha256),
  feature_id text NOT NULL,geometry public.geometry(MultiPolygon,4326) NOT NULL,properties jsonb NOT NULL,
  PRIMARY KEY(packet_sha256,feature_id),CHECK(public.ST_IsValid(geometry) AND NOT public.ST_IsEmpty(geometry))
);
CREATE INDEX discovery_road_corridor_location ON rockdev.discovery_road_corridors USING gist(geometry);
CREATE VIEW rockdev.discovery_current_road_corridor_packets WITH(security_invoker=true) AS
SELECT DISTINCT ON(p.geographic_snapshot_id,p.scope_sha256) p.*
FROM rockdev.discovery_road_corridor_packets p JOIN rockdev.geographic_search_snapshots s ON s.snapshot_id=p.geographic_snapshot_id
WHERE s.active ORDER BY p.geographic_snapshot_id,p.scope_sha256,p.created_at DESC,p.packet_sha256 DESC;
CREATE VIEW rockdev.discovery_current_road_corridors WITH(security_invoker=true) AS
SELECT f.* FROM rockdev.discovery_road_corridors f JOIN rockdev.discovery_current_road_corridor_packets p USING(packet_sha256);
CREATE FUNCTION rockdev.discovery_road_corridor_context_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:discovery-context-sources',0));
  INSERT INTO rockdev.discovery_context_epochs(source_kind,source_id,detail)
  VALUES('GEOGRAPHIC',NEW.packet_sha256,jsonb_build_object('reason','ROAD_CORRIDOR_REVIEW_CONTEXT',
    'geographicSnapshotId',NEW.geographic_snapshot_id,'sourceSha256',NEW.source_sha256));
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.discovery_road_corridor_context_changed() FROM PUBLIC;
CREATE TRIGGER discovery_road_corridor_context_changed AFTER INSERT ON rockdev.discovery_road_corridor_packets
  FOR EACH ROW EXECUTE FUNCTION rockdev.discovery_road_corridor_context_changed();
CREATE TRIGGER discovery_road_corridor_packet_immutable BEFORE UPDATE OR DELETE ON rockdev.discovery_road_corridor_packets
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER discovery_road_corridor_packet_no_truncate BEFORE TRUNCATE ON rockdev.discovery_road_corridor_packets
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER discovery_road_corridor_immutable BEFORE UPDATE OR DELETE ON rockdev.discovery_road_corridors
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER discovery_road_corridor_no_truncate BEFORE TRUNCATE ON rockdev.discovery_road_corridors
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT ON rockdev.discovery_road_corridor_packets,rockdev.discovery_road_corridors TO rockdev_api;
    GRANT SELECT ON rockdev.discovery_current_road_corridor_packets,rockdev.discovery_current_road_corridors TO rockdev_api;
  END IF;
END $$;
