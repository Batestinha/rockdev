-- Shared, durable admission accounting for optional Google 3D map creation.
-- Failed/abandoned starts retain their allowance: usage is never understated.
CREATE TABLE rockdev.google_3d_load_allowances (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reserved_at timestamptz NOT NULL,
  actor_id uuid NOT NULL
);
CREATE INDEX google_3d_load_allowances_reserved_at_idx
  ON rockdev.google_3d_load_allowances (reserved_at);
REVOKE ALL ON rockdev.google_3d_load_allowances FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rockdev_api') THEN
    GRANT SELECT, INSERT ON rockdev.google_3d_load_allowances TO rockdev_api;
    GRANT USAGE ON SEQUENCE rockdev.google_3d_load_allowances_id_seq TO rockdev_api;
  END IF;
END $$;
