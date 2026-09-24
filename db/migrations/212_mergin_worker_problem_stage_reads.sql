-- Native intake can create a Boulder only after the problem-stage guard reads
-- the related drawing status. Keep the Mergin worker on a column allowlist.
DO $grants$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_mergin_worker') THEN
    GRANT SELECT(state,archived_at) ON rockdev.drawing_documents
      TO rockdev_mergin_worker;
  END IF;
END $grants$;
