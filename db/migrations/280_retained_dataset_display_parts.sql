-- Uploaded datasets completed before map overlays were introduced already have
-- authoritative geometry. Add only their missing derived display pieces; never
-- refresh a snapshot or change any saved selection to make it visible on a map.
INSERT INTO rockdev.overlay_feature_parts(snapshot_id,feature_key,part,geometry)
SELECT f.snapshot_id,f.feature_key,
  row_number() OVER(PARTITION BY f.snapshot_id,f.feature_key)::integer,p.geometry
FROM rockdev.scanning_source_features f
JOIN rockdev.scanning_source_snapshots s ON s.id=f.snapshot_id AND s.state='COMPLETE'
CROSS JOIN LATERAL ST_Subdivide(
  ST_Transform(ST_Intersection(f.geometry,ST_MakeEnvelope(-180,-85,180,85,4326)),3857),256) p(geometry)
WHERE NOT ST_IsEmpty(p.geometry) AND NOT EXISTS(
  SELECT 1 FROM rockdev.overlay_feature_parts existing
  WHERE existing.snapshot_id=f.snapshot_id AND existing.feature_key=f.feature_key
);
