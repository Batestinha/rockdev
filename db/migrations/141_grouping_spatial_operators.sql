-- Updates made by rollup triggers invoke the retained geometry revision guards.
-- Resolve PostGIS equality operators in those nested invocations as well.
ALTER FUNCTION rockdev.refresh_group_stages() SET search_path=pg_catalog,public;
