-- A guidebook split into several files states the same area in each. They share one
-- place: the first area keeps its binding and the others point at it.
CREATE TABLE rockdev.catalog_area_aliases (
  source_id uuid NOT NULL,
  source_subject_id text NOT NULL,
  record_id uuid NOT NULL REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (source_id,source_subject_id)
);
CREATE INDEX catalog_area_alias_record ON rockdev.catalog_area_aliases (record_id);
REVOKE ALL ON rockdev.catalog_area_aliases FROM PUBLIC;
DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT,UPDATE,DELETE ON rockdev.catalog_area_aliases TO rockdev_api;
  END IF;
END;
$grant$;
