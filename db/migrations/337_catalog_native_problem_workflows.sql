-- A source problem has a native identity before a drawing exists. Drawing
-- attachment retains that identity; field edits use the collaboration journal.
ALTER TABLE rockdev.undrawn_problems ADD COLUMN last_editor_id uuid,
 ADD COLUMN drawing_document_id uuid REFERENCES rockdev.drawing_documents(id);
CREATE INDEX undrawn_problem_boulder ON rockdev.undrawn_problems(boulder_id) WHERE drawing_document_id IS NULL;
CREATE INDEX undrawn_problem_container ON rockdev.undrawn_problems(container_place_id) WHERE drawing_document_id IS NULL;
CREATE TRIGGER catalog_projection_changed AFTER INSERT OR UPDATE OR DELETE ON rockdev.undrawn_problems
 FOR EACH STATEMENT EXECUTE FUNCTION rockdev.mark_catalog_projection_dirty();
CREATE TRIGGER catalog_projection_changed AFTER INSERT OR UPDATE OR DELETE ON rockdev.catalog_source_bindings
 FOR EACH STATEMENT EXECUTE FUNCTION rockdev.mark_catalog_projection_dirty();
-- Source updates invalidate saved field revisions exactly as a concurrent
-- collaborator would. They never take a lease or impersonate a human editor.
CREATE FUNCTION rockdev.catalog_problem_field_revision() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE key text; before_value text; after_value text;
BEGIN
 IF current_setting('rockdev.collaboration_field_mutation',true)='on' THEN RETURN NEW; END IF;
 FOREACH key IN ARRAY ARRAY['PROBLEM_NAME','GRADE_VALUE','DESCRIPTION'] LOOP
  before_value:=CASE key WHEN 'PROBLEM_NAME' THEN OLD.name WHEN 'GRADE_VALUE' THEN OLD.grade ELSE OLD.description END;
  after_value:=CASE key WHEN 'PROBLEM_NAME' THEN NEW.name WHEN 'GRADE_VALUE' THEN NEW.grade ELSE NEW.description END;
  IF before_value IS DISTINCT FROM after_value THEN
   INSERT INTO rockdev.collaboration_field_revisions(record_kind,record_id,field_key,revision)
    VALUES('PROBLEM',NEW.id,key,2) ON CONFLICT(record_kind,record_id,field_key)
    DO UPDATE SET revision=rockdev.collaboration_field_revisions.revision+1;
  END IF;
 END LOOP; RETURN NEW;
END $$;
CREATE TRIGGER catalog_problem_field_revision AFTER UPDATE ON rockdev.undrawn_problems
 FOR EACH ROW EXECUTE FUNCTION rockdev.catalog_problem_field_revision();
-- Security-invoker observation readers need the withdrawal filter as well.
DO $$ DECLARE role_name text; BEGIN
 FOR role_name IN SELECT grantee FROM information_schema.role_table_grants
  WHERE table_schema='rockdev' AND table_name='discovery_observations' AND privilege_type='SELECT' LOOP
   IF role_name<>'PUBLIC' THEN EXECUTE format('GRANT SELECT ON rockdev.catalog_source_observation_withdrawals TO %I',role_name); END IF;
 END LOOP;
END $$;
CREATE OR REPLACE FUNCTION rockdev.active_boulder_problem_count(target uuid) RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT count(*)::integer FROM (
  SELECT line.id FROM rockdev.topo_lines line JOIN rockdev.drawing_documents drawing ON drawing.id=line.drawing_document_id
  JOIN rockdev.protected_photos protected ON protected.id=drawing.photo_id
  JOIN rockdev.photo_submissions photo ON photo.id=protected.submission_id
  WHERE photo.boulder_id=target AND photo.archived_at IS NULL AND line.state='ACTIVE' AND line.archived_at IS NULL
   AND drawing.state IN('ACTIVE','PENDING_PROVISION') AND drawing.archived_at IS NULL
  UNION SELECT id FROM rockdev.undrawn_problems WHERE boulder_id=target AND archived_at IS NULL AND drawing_document_id IS NULL
 ) problems;
$$;
CREATE FUNCTION rockdev.refresh_undrawn_problem_stage() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP='UPDATE' AND OLD.boulder_id IS DISTINCT FROM NEW.boulder_id AND OLD.boulder_id IS NOT NULL THEN
  PERFORM rockdev.refresh_boulder_problem_stage(OLD.boulder_id,'SOURCE_PROBLEM',NEW.id); END IF;
 IF NEW.boulder_id IS NOT NULL THEN PERFORM rockdev.refresh_boulder_problem_stage(NEW.boulder_id,'SOURCE_PROBLEM',NEW.id); END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER undrawn_problem_stage AFTER INSERT OR UPDATE OF boulder_id,archived_at,drawing_document_id ON rockdev.undrawn_problems
 FOR EACH ROW EXECUTE FUNCTION rockdev.refresh_undrawn_problem_stage();
