-- Durable operator-only staging. Published geographic evidence stays immutable.
CREATE TABLE rockdev.geographic_import_entries (
  LIKE rockdev.geographic_search_entries INCLUDING DEFAULTS INCLUDING CONSTRAINTS,
  PRIMARY KEY(snapshot_id,feature_id),
  FOREIGN KEY(snapshot_id) REFERENCES rockdev.geographic_search_snapshots(snapshot_id)
);
CREATE INDEX geographic_import_localities ON rockdev.geographic_import_entries USING gist(location)
  WHERE category IN ('city','town','village','hamlet');
CREATE TABLE rockdev.geographic_import_exclusions (
  LIKE rockdev.discovery_exclusion_features INCLUDING DEFAULTS INCLUDING CONSTRAINTS,
  PRIMARY KEY(snapshot_id,feature_id),
  FOREIGN KEY(snapshot_id) REFERENCES rockdev.geographic_search_snapshots(snapshot_id)
);
-- No API or worker grants: only the one-time database owner importer uses these.
REVOKE ALL ON rockdev.geographic_import_entries,rockdev.geographic_import_exclusions FROM PUBLIC;
