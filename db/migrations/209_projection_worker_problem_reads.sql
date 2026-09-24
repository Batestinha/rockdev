-- The Mergin publisher reads committed problem state while constructing a
-- service projection. It receives only the columns needed for that snapshot.
DO $grants$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_mergin_worker') THEN
    GRANT SELECT(id,drawing_document_id,stable_code,created_at,state,problem_name,
      grade_system,grade_value,description,metadata_revision,archived_at)
      ON rockdev.topo_lines TO rockdev_mergin_worker;
    GRANT SELECT(id,photo_id) ON rockdev.drawing_documents TO rockdev_mergin_worker;
  END IF;
END $grants$;
