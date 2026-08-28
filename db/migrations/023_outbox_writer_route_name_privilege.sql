-- The outbox shape constraint and insert guard reference this immutable naming
-- helper. PostgreSQL checks function access for every outbox writer even when
-- the inserted topic is unrelated to Drawpile.

DO $grant_outbox_writer_route_name$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_api') THEN
    GRANT EXECUTE ON FUNCTION
      rockdev.drawpile_route_layer_name(text,text)
    TO rockdev_api;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_mergin_worker'
  ) THEN
    GRANT EXECUTE ON FUNCTION
      rockdev.drawpile_route_layer_name(text,text)
    TO rockdev_mergin_worker;
  END IF;
END;
$grant_outbox_writer_route_name$;
