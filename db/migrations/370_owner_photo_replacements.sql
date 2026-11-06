-- Retain historical Catalog links and receipts, while recording the owner of
-- a native replacement completed after the shared climbing cutover.
ALTER TABLE rockdev.photo_replacements ADD COLUMN climbing_place_id text;
ALTER TABLE rockdev.photo_replacements DROP CONSTRAINT photo_replacements_check2;
ALTER TABLE rockdev.photo_replacements ADD CONSTRAINT photo_replacement_publication_receipt CHECK (
 CASE WHEN climbing_place_id IS NULL THEN
   (state='CATALOG_PUBLISHED' OR (state='COMPLETED' AND catalog_link_id IS NOT NULL))=(catalog_receipt IS NOT NULL)
 ELSE state<>'CATALOG_PUBLISHED' OR catalog_receipt IS NOT NULL END
);
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
  GRANT UPDATE(climbing_place_id) ON rockdev.photo_replacements TO rockdev_api;
 END IF;
END $$;
