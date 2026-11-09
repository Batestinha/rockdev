-- A newer photo from a source replaces every earlier crop of a boulder, so a
-- problem can now pass through more than one import of the same source (the
-- crop it was first drawn on, then the photo that replaced it), and an import
-- can replace an earlier partial delivery of the same image. Each import keeps
-- its own derived identity; the old one-import-per-problem and
-- one-import-per-image rules from the first import design no longer hold.
ALTER TABLE rockdev.source_topo_import_lines DROP CONSTRAINT source_topo_import_lines_source_problem_id_key;
CREATE INDEX source_topo_import_line_problem ON rockdev.source_topo_import_lines(source_problem_id);
ALTER TABLE rockdev.source_topo_imports DROP CONSTRAINT source_topo_imports_source_id_image_sha256_boulder_id_key;
CREATE INDEX source_topo_import_image ON rockdev.source_topo_imports(source_id,image_sha256,boulder_id);
