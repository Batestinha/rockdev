-- PostgreSQL requires an UPDATE privilege for SELECT ... FOR UPDATE, even
-- when the query only locks a row. The immutable trigger still rejects any
-- attempted row change; this column grant only permits the claim transaction
-- to lock replacement requests while it creates their append-only receipts.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rockdev_api') THEN
    GRANT UPDATE(job_id) ON rockdev.discovery_polygon_replacement_requests TO rockdev_api;
  END IF;
END $$;
