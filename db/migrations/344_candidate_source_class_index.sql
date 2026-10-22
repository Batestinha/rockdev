-- Keep source labels current without decompressing national candidate payloads on every map-key read.
-- The partial expression index also bounds negative lookups and changes with candidate writes.
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='60s';
CREATE INDEX discovery_candidates_source_class ON rockdev.discovery_candidates (
  pipeline,
  (CASE WHEN kind IN ('BOULDER','LOW_CLIFF','CLIMBING_FEATURE') THEN 'MACHINE_BOULDER'
    ELSE coalesce(rockdev.discovery_area_type(kind,payload),CASE WHEN kind='CLIFF_TO_APRON' THEN 'ROCKFALL_RECEIVING' ELSE 'COMPLEX_CLUSTER' END) END),
  import_snapshot_id
) WHERE NOT excluded;
