-- Metadata and lifecycle revisions can render identical pixels. The media
-- object is content-addressed, so immutable revisions may share its key.
ALTER TABLE rockdev.drawing_revisions
  DROP CONSTRAINT drawing_revisions_rendered_object_key_key;
