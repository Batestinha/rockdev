-- A guide's original topo photo, printed lines and all, shown read-only until its cleaned photo replaces it
-- (user, 2026-11-09). The mark travels from the feed to the import that put the photo on the boulder.
ALTER TABLE rockdev.source_topo_inbox ADD COLUMN provisional boolean NOT NULL DEFAULT false;
ALTER TABLE rockdev.source_topo_imports ADD COLUMN provisional boolean NOT NULL DEFAULT false;
CREATE INDEX source_topo_imports_provisional_photo ON rockdev.source_topo_imports(photo_id) WHERE provisional;
