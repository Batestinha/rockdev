-- New native references; retained artifacts and IDs remain unchanged.
CREATE OR REPLACE FUNCTION rockdev.guard_native_climbing_problem() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE core rockdev.climbing_cache; parent text; requested text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND configured) THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND OLD.canonical_problem_id IS NOT NULL AND NEW.canonical_problem_id IS DISTINCT FROM OLD.canonical_problem_id
  AND NOT EXISTS(SELECT 1 FROM rockdev.climbing_cache c WHERE c.id=NEW.canonical_problem_id AND OLD.canonical_problem_id=ANY(c.aliases)) THEN
  RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='A native layer cannot replace its climbing identity';
 END IF;
 requested:=coalesce(NEW.canonical_problem_id,NEW.id::text);
 SELECT * INTO core FROM rockdev.climbing_cache c WHERE (c.id=requested OR requested=ANY(c.aliases)) AND c.record->>'kind' IN('PROBLEM','ROUTE','PITCH');
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='A native layer requires an owner problem'; END IF;
 SELECT binding.canonical_id INTO parent FROM rockdev.drawing_documents d JOIN rockdev.protected_photos p ON p.id=d.photo_id
  JOIN rockdev.photo_submissions s ON s.id=p.submission_id JOIN rockdev.climbing_media_bindings binding ON binding.id=s.boulder_id
  WHERE d.id=NEW.drawing_document_id;
 IF (TG_OP='INSERT' OR NEW.drawing_document_id IS DISTINCT FROM OLD.drawing_document_id) AND core.record->>'parentId' IS DISTINCT FROM parent AND NOT EXISTS(SELECT 1 FROM rockdev.climbing_cache route WHERE route.id=parent AND route.record->>'kind'='ROUTE' AND route.record#>'{route,pitchIds}' ? core.id) THEN
  RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='The problem and photo must have the same owner place';
 END IF;
 IF TG_OP='UPDATE' AND (
  NEW.problem_name IS DISTINCT FROM OLD.problem_name AND NEW.problem_name IS DISTINCT FROM core.record->>'name' OR
  NEW.description IS DISTINCT FROM OLD.description AND coalesce(NEW.description,'') IS DISTINCT FROM core.record->>'description' OR
  NEW.grade_value IS DISTINCT FROM OLD.grade_value AND NEW.grade_value IS DISTINCT FROM core.record#>>'{grade,value}' OR
  NEW.grade_system IS DISTINCT FROM OLD.grade_system AND NEW.grade_system IS DISTINCT FROM core.record#>>'{grade,system}'
 ) THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='Problem metadata must be committed by Rockexplorer'; END IF;
 NEW.climbing_archived_at:=CASE WHEN core.record->>'stage'='ARCHIVED' THEN CASE WHEN TG_OP='UPDATE' THEN coalesce(OLD.climbing_archived_at,core.updated_at) ELSE core.updated_at END END;
 NEW.canonical_problem_id:=core.id;NEW.problem_name:=core.record->>'name';NEW.description:=core.record->>'description';
 NEW.grade_value:=core.record#>>'{grade,value}';NEW.grade_system:=core.record#>>'{grade,system}';NEW.metadata_revision:=core.revision;
 RETURN NEW;
END $$;

-- An owner problem's revision (its name, grade, description, sources, stage...) is copied onto its
-- lines but no longer queues a drawing render: none of it is drawn. Lines, colours and numbering
-- queue their own renders (2026-11-09: 1,169 renders a day, every one an identical image).
CREATE OR REPLACE FUNCTION rockdev.refresh_native_climbing_bindings() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE identity text;
BEGIN
 IF NEW.record->>'kind' IN ('BOULDER','LOW_CLIFF','CLIFF','ROUTE','SECTOR') THEN
  FOR identity IN SELECT DISTINCT unnest(array_prepend(NEW.id,NEW.aliases)) LOOP
   IF identity~'^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$' THEN
    INSERT INTO rockdev.climbing_media_bindings(id,canonical_id) VALUES(identity::uuid,NEW.id)
     ON CONFLICT(id) DO UPDATE SET canonical_id=EXCLUDED.canonical_id WHERE rockdev.climbing_media_bindings.canonical_id IS DISTINCT FROM EXCLUDED.canonical_id;
   END IF;
  END LOOP;
 END IF;
 IF NEW.record->>'kind' IN('PROBLEM','ROUTE','PITCH') THEN
  UPDATE rockdev.topo_lines line SET canonical_problem_id=NEW.id,
    problem_name=NEW.record->>'name',description=NEW.record->>'description',
    grade_value=NEW.record#>>'{grade,value}',grade_system=NEW.record#>>'{grade,system}',metadata_revision=NEW.revision
   WHERE (line.canonical_problem_id=NEW.id OR line.canonical_problem_id=ANY(NEW.aliases) OR line.id::text=ANY(NEW.aliases) OR line.id::text=NEW.id)
    AND (line.canonical_problem_id IS DISTINCT FROM NEW.id OR line.metadata_revision IS DISTINCT FROM NEW.revision);
 END IF;
 RETURN NEW;
END $$;

DO $$ DECLARE definition text; rewritten text; BEGIN
 SELECT pg_get_functiondef('rockdev.lock_current_media_boulder(uuid)'::regprocedure) INTO definition;
 rewritten:=replace(definition,$old$IN('BOULDER','LOW_CLIFF')$old$,$new$IN('BOULDER','LOW_CLIFF','CLIFF','ROUTE','SECTOR')$new$);
 IF rewritten=definition THEN RAISE EXCEPTION 'Expected owner media guard is absent'; END IF;
 EXECUTE rewritten;
END $$;
