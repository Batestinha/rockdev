-- Every association for the exact native photo must be considered, including
-- another source, page, body or pending import. Do not read image_bytes.
--
-- A populated deployment must prebuild this index CONCURRENTLY using
-- scripts/prebuild-source-topo-photo-index.ts (outside the runner's transaction).
-- Only an empty fresh schema may create it in this transaction. An existing
-- exact valid index is read/verified, never rebuilt or write-locked here.
SET LOCAL search_path = pg_catalog;
DO $source_photo_index$
DECLARE
  expected_definition constant text :=
    'CREATE INDEX source_topo_imports_photo ON rockdev.source_topo_imports USING btree (photo_id) WHERE (photo_id IS NOT NULL)';
  valid_index boolean;
BEGIN
  IF to_regclass('rockdev.source_topo_imports_photo') IS NULL THEN
    IF EXISTS (SELECT 1 FROM rockdev.source_topo_imports LIMIT 1) THEN
      RAISE EXCEPTION 'source_topo_imports_photo must be prebuilt CONCURRENTLY before migration 421 on a populated database';
    END IF;
    EXECUTE 'CREATE INDEX IF NOT EXISTS source_topo_imports_photo ON rockdev.source_topo_imports(photo_id) WHERE photo_id IS NOT NULL';
  END IF;
  SELECT i.indisvalid AND i.indisready AND i.indislive AND
      i.indrelid='rockdev.source_topo_imports'::regclass AND
      pg_get_indexdef(i.indexrelid)=expected_definition
    INTO valid_index
    FROM pg_index i WHERE i.indexrelid=to_regclass('rockdev.source_topo_imports_photo');
  IF valid_index IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'source_topo_imports_photo is absent, invalid or has a different definition; inspect the exact index before proceeding';
  END IF;
END
$source_photo_index$;
