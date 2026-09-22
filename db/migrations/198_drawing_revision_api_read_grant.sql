-- The API hosts the drawing revision worker and reads its retained attempt
-- before claiming a pending reconciliation. Migration 191 granted writes but
-- omitted this read, leaving previews pending without a worker attempt.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rockdev_api') THEN
    GRANT SELECT ON rockdev.drawing_revision_attempts TO rockdev_api;
  END IF;
END;
$$;
