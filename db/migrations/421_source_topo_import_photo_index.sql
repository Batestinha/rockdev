-- A native pane may have associations from different sources, pages, images,
-- and pending imports. The current presentation proof must read ALL such
-- associations for its small, exact native-photo roster, not only the tuple
-- already believed to belong to the owner. Do not read the image_bytes.
CREATE INDEX source_topo_imports_photo ON rockdev.source_topo_imports(photo_id) WHERE photo_id IS NOT NULL;
