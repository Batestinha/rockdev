-- Mergin boulder writes run the security-invoker problem-stage guard. Preserve
-- its existing projection authority with only the columns needed to count
-- active metadata-only problems; source facts and problem edits stay private.
DO $grants$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_mergin_worker') THEN
    GRANT SELECT(id,boulder_id,archived_at,drawing_document_id)
      ON rockdev.undrawn_problems TO rockdev_mergin_worker;
  END IF;
END $grants$;
