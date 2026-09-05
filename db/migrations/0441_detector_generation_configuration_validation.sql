-- Target-044 patch level 1. PostgreSQL exposes jsonb_array_length but has no
-- jsonb_object_length built-in. Migration 043 intentionally catches malformed
-- configurations, so the unresolved function made every valid profile return
-- false instead of surfacing an error. Supply the narrowly scoped helper in
-- rockdev and pin the validator search path before the optional LNEG migration.

CREATE FUNCTION rockdev.jsonb_object_length(document jsonb)
RETURNS integer
LANGUAGE sql
IMMUTABLE
STRICT
PARALLEL SAFE
SET search_path = pg_catalog
AS $function$
  SELECT count(*)::integer FROM jsonb_object_keys(document)
$function$;

REVOKE ALL ON FUNCTION rockdev.jsonb_object_length(jsonb) FROM PUBLIC;

ALTER FUNCTION rockdev.detector_generation_configuration_valid(jsonb)
  SET search_path = pg_catalog, rockdev;

DO $conditional_grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_api') THEN
    GRANT EXECUTE ON FUNCTION rockdev.jsonb_object_length(jsonb) TO rockdev_api;
  END IF;
END;
$conditional_grants$;
