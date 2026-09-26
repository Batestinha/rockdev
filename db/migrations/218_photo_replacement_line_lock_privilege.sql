-- Preparing a replacement locks existing line mappings before copying source
-- problems. PostgreSQL requires UPDATE privilege for SELECT ... FOR UPDATE.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rockdev_api') THEN
    GRANT UPDATE ON rockdev.photo_replacement_line_versions TO rockdev_api;
  END IF;
END $$;
