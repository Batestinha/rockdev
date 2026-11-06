-- A problem's lifecycle is owned independently of any one drawing layer.
ALTER TABLE rockdev.topo_lines ADD COLUMN climbing_archived_at timestamptz;
DROP TRIGGER climbing_media_line ON rockdev.topo_lines;
CREATE TRIGGER climbing_media_line AFTER INSERT OR UPDATE OF state,archived_at,drawing_document_id,canonical_problem_id ON rockdev.topo_lines
 FOR EACH ROW EXECUTE FUNCTION rockdev.climbing_media_native_changed();
DROP TRIGGER climbing_media_submission ON rockdev.photo_submissions;
CREATE TRIGGER climbing_media_submission AFTER UPDATE OF boulder_id,archived_at,captured_at ON rockdev.photo_submissions
 FOR EACH ROW EXECUTE FUNCTION rockdev.climbing_media_native_changed();
DO $$ DECLARE definition text; BEGIN
 SELECT pg_get_functiondef('rockdev.guard_native_climbing_problem()'::regprocedure) INTO definition;
 definition:=replace(definition,'NEW.canonical_problem_id:=core.id;',
  'NEW.climbing_archived_at:=CASE WHEN core.record->>''stage''=''ARCHIVED'' THEN CASE WHEN TG_OP=''UPDATE'' THEN coalesce(OLD.climbing_archived_at,core.updated_at) ELSE core.updated_at END END; NEW.canonical_problem_id:=core.id;');
 EXECUTE definition;
END $$;
UPDATE rockdev.topo_lines line SET climbing_archived_at=core.updated_at FROM rockdev.climbing_cache core
 WHERE core.id=line.canonical_problem_id AND core.record->>'stage'='ARCHIVED';
