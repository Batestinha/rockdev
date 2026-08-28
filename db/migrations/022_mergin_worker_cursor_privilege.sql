-- The intake transaction locks the registered project row before accepting an
-- immutable version. Its intake-batch trigger then advances only the four
-- reconciliation cursor columns. Keep that capability column-scoped.

DO $grant_mergin_worker_cursor$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_mergin_worker'
  ) THEN
    GRANT UPDATE (
      last_reconciled_version,
      last_changeset_sha256,
      last_reconciled_at,
      last_reconciled_batch_id
    ) ON TABLE rockdev.mergin_projects TO rockdev_mergin_worker;
  END IF;
END;
$grant_mergin_worker_cursor$;

COMMENT ON COLUMN rockdev.mergin_projects.last_reconciled_version IS
  'Monotonic immutable-version cursor advanced only by the Mergin intake transaction.';
