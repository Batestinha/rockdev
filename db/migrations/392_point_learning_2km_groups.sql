-- Point learning groups (2026-11-09). Precisely placed boulders cluster in a few crags, so hashed
-- 10 km groups held every known boulder in three groups and none in TEST: the point ranker could
-- never be evaluated. Learning now uses 2 km groups in a fixed five-colouring (services/api
-- discovery-point-learning.ts pointFeedbackPartition). A place keeps the first group it was seen in,
-- as before; the 10 km assignments stay in discovery_core_learning_groups as history. No point
-- examples or ranker models existed when this changed.
CREATE TABLE rockdev.discovery_core_learning_groups_v2(
  place_id text PRIMARY KEY,
  spatial_group text NOT NULL CHECK (spatial_group ~ '^EPSG:3763:2km:-?[0-9]+:-?[0-9]+$')
);
CREATE TRIGGER core_learning_groups_v2_immutable BEFORE UPDATE OR DELETE ON rockdev.discovery_core_learning_groups_v2
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER core_learning_groups_v2_no_truncate BEFORE TRUNCATE ON rockdev.discovery_core_learning_groups_v2
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
REVOKE ALL ON rockdev.discovery_core_learning_groups_v2 FROM PUBLIC;
GRANT SELECT,INSERT ON rockdev.discovery_core_learning_groups_v2 TO rockdev_api;
GRANT SELECT ON rockdev.discovery_core_learning_groups_v2 TO rockdev_operator;

INSERT INTO rockdev.discovery_core_learning_groups_v2(place_id,spatial_group)
SELECT e.place_id,'EPSG:3763:2km:'||floor(ST_X(p.point)/2000)::int||':'||floor(ST_Y(p.point)/2000)::int
FROM rockdev.discovery_core_learning_evidence e
CROSS JOIN LATERAL (SELECT ST_Transform(e.location,3763) point) p
WHERE e.active AND e.location IS NOT NULL
ON CONFLICT (place_id) DO NOTHING;
