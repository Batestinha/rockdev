-- An owner problem's revision (its name, grade, description, sources, stage...) is copied onto its
-- lines but no longer queues a drawing render: none of it is drawn. Lines, colours and numbering
-- queue their own renders (2026-11-09: 1,169 renders a day, every one an identical image).
CREATE OR REPLACE FUNCTION rockdev.refresh_native_climbing_bindings() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE identity text;
BEGIN
 IF NEW.record->>'kind' IN ('BOULDER','LOW_CLIFF') THEN
  FOR identity IN SELECT DISTINCT unnest(array_prepend(NEW.id,NEW.aliases)) LOOP
   IF identity~'^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$' THEN
    INSERT INTO rockdev.climbing_media_bindings(id,canonical_id) VALUES(identity::uuid,NEW.id)
     ON CONFLICT(id) DO UPDATE SET canonical_id=EXCLUDED.canonical_id;
   END IF;
  END LOOP;
 ELSIF NEW.record->>'kind'='PROBLEM' THEN
  UPDATE rockdev.topo_lines line SET canonical_problem_id=NEW.id,
    problem_name=NEW.record->>'name',description=NEW.record->>'description',
    grade_value=NEW.record#>>'{grade,value}',grade_system=NEW.record#>>'{grade,system}',metadata_revision=NEW.revision
   WHERE (line.canonical_problem_id=NEW.id OR line.canonical_problem_id=ANY(NEW.aliases) OR line.id::text=ANY(NEW.aliases) OR line.id::text=NEW.id)
    AND (line.canonical_problem_id IS DISTINCT FROM NEW.id OR line.metadata_revision IS DISTINCT FROM NEW.revision);
 END IF;
 RETURN NEW;
END $$;
