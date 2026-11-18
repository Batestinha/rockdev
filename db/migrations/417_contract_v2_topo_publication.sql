-- A publication proves the exact immutable photo and every expected annotation.
-- Old revisions remain history; promotion requires the shared v2 renderer.
CREATE OR REPLACE FUNCTION rockdev.climbing_render_promotion(state rockdev.climbing_render_states,
  OUT ready boolean,OUT ids uuid[],OUT drawings jsonb,OUT numbers jsonb,OUT labels jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE photo jsonb; route jsonb; proof jsonb; presentation jsonb; revision_id uuid; photo_sha text;
 expected uuid[]; actual uuid[]; n integer; x numeric;
BEGIN
 ready:=false;ids:='{}';drawings:='{}';numbers:='{}';labels:='{}';
 FOR photo IN SELECT value FROM jsonb_array_elements(state.manifest->'photos') LOOP
  ids:=array_append(ids,(photo->>'photoId')::uuid);
  IF jsonb_array_length(photo->'problemIds')=0 THEN CONTINUE; END IF;
  SELECT r.id,r.verification_result,b.sha256 INTO revision_id,proof,photo_sha
   FROM rockdev.drawing_documents d JOIN rockdev.drawing_revisions r ON r.id=d.latest_verified_revision_id AND r.verified
   JOIN rockdev.protected_photos p ON p.id=d.photo_id JOIN rockdev.media_blobs b ON b.id=p.blob_id
   WHERE d.id=(photo->>'drawingId')::uuid AND p.id=(photo->>'photoId')::uuid
    AND p.publication_state='ACTIVE' AND p.deleted_at IS NULL AND d.archived_at IS NULL AND d.state<>'ARCHIVED';
  presentation:=proof->'presentation';
  IF presentation IS NULL OR presentation->>'schemaVersion' IS DISTINCT FROM '6'
   OR presentation->>'policy' IS DISTINCT FROM 'ROCKSUITE_TOPO_V2'
   OR presentation#>>'{numbering,boulderId}' IS DISTINCT FROM state.place_id
   OR (presentation#>>'{numbering,revision}')::bigint IS DISTINCT FROM state.revision
   OR proof#>>'{background,blobSha256}' IS DISTINCT FROM photo_sha THEN RETURN; END IF;
  SELECT array_agg(value::uuid ORDER BY value::uuid) INTO expected FROM jsonb_array_elements_text(photo->'problemIds');
  SELECT array_agg((value->>'lineId')::uuid ORDER BY (value->>'lineId')::uuid) INTO actual FROM jsonb_array_elements(presentation->'routes');
  IF actual IS DISTINCT FROM expected THEN RETURN; END IF;
  SELECT array_agg(value::uuid ORDER BY value::uuid) INTO actual FROM jsonb_array_elements_text(proof->'activeLineIds');
  IF actual IS DISTINCT FROM expected THEN RETURN; END IF;
  n:=0;x:=-1;
  FOR route IN SELECT value FROM jsonb_array_elements(presentation->'routes') ORDER BY (value->>'number')::integer LOOP
   n:=n+1;
   IF route->>'labelDrawn' IS DISTINCT FROM 'true' OR route->'startPosition' IS NULL OR route->'startPosition'='null'::jsonb
    OR (route->>'number')::integer IS DISTINCT FROM n OR (route#>>'{startPosition,0}')::numeric<x
    OR coalesce((proof#>>ARRAY['activeLinePixelCounts',route->>'lineId'])::bigint,0)<=0 THEN RETURN; END IF;
   x:=(route#>>'{startPosition,0}')::numeric;
   numbers:=numbers||jsonb_build_object(route->>'lineId',n);
  END LOOP;
  drawings:=drawings||jsonb_build_object(photo->>'drawingId',revision_id);
 END LOOP;
 -- Undrawn climbs have no topo-local label. Stable climb IDs remain available.
 ready:=true;
END $$;
REVOKE ALL ON FUNCTION rockdev.climbing_render_promotion(rockdev.climbing_render_states) FROM PUBLIC;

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
 IF (TG_OP='INSERT' OR NEW.drawing_document_id IS DISTINCT FROM OLD.drawing_document_id) AND core.record->>'parentId' IS DISTINCT FROM parent
  AND core.record#>>'{climb,sectorId}' IS DISTINCT FROM parent
  AND core.record#>>'{climb,areaId}' IS DISTINCT FROM parent
  AND core.record#>>'{climb,regionId}' IS DISTINCT FROM parent AND NOT EXISTS(SELECT 1 FROM rockdev.climbing_cache route WHERE route.id=parent AND route.record->>'kind'='ROUTE' AND route.record#>'{route,pitchIds}' ? core.id) THEN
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
 IF NEW.record->>'kind' IN ('BOULDER','LOW_CLIFF','CLIFF','ROUTE','SECTOR','AREA','REGION') THEN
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
 rewritten:=replace(definition,$old$IN('BOULDER','LOW_CLIFF','CLIFF','ROUTE','SECTOR')$old$,$new$IN('BOULDER','LOW_CLIFF','CLIFF','ROUTE','SECTOR','AREA','REGION')$new$);
 IF rewritten=definition THEN RAISE EXCEPTION 'Expected owner media guard is absent'; END IF;
 EXECUTE rewritten;
END $$;
-- Backfill only absent bindings; no canonical record or revision is rewritten.
INSERT INTO rockdev.climbing_media_bindings(id,canonical_id)
 SELECT id::uuid,id FROM rockdev.climbing_cache WHERE record->>'kind' IN ('AREA','REGION')
 AND id~'^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$'
 ON CONFLICT DO NOTHING;
