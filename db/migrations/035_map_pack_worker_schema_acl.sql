-- Migration 034 introduced the dedicated portable-map-pack worker role and
-- relation grants, but omitted the schema USAGE privilege required to reach
-- those relations. Keep the correction append-only because 034 has already
-- been deployed and is part of the immutable migration ledger.

DO $grant_map_pack_worker_schema$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_map_pack_worker'
  ) THEN
    GRANT USAGE ON SCHEMA rockdev TO rockdev_map_pack_worker;
  END IF;
END;
$grant_map_pack_worker_schema$;
