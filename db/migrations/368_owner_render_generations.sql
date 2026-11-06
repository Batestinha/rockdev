-- Disposable render coordination follows the shared owner's numbering plan.
-- Frozen presentations remain immutable until every photo verifies that plan.
CREATE TABLE rockdev.climbing_render_generations(
 place_id text NOT NULL,revision bigint NOT NULL CHECK(revision>0),manifest jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(place_id,revision)
);
CREATE TABLE rockdev.climbing_render_presentations(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),place_id text NOT NULL,revision bigint NOT NULL,
 photo_ids uuid[] NOT NULL,drawing_revisions jsonb NOT NULL,numbers jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(place_id,revision) REFERENCES rockdev.climbing_render_generations(place_id,revision)
);
CREATE TABLE rockdev.climbing_render_states(
 place_id text PRIMARY KEY,revision bigint NOT NULL DEFAULT 0,manifest jsonb NOT NULL DEFAULT '{}',
 presentation_id uuid REFERENCES rockdev.climbing_render_presentations(id)
);
DO $$ DECLARE relation text; BEGIN
 FOREACH relation IN ARRAY ARRAY['climbing_render_generations','climbing_render_presentations'] LOOP
  EXECUTE format('CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record()',relation);
  EXECUTE format('CREATE TRIGGER no_truncate BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record()',relation);
 END LOOP;
END $$;
CREATE FUNCTION rockdev.promote_climbing_render(target text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE state rockdev.climbing_render_states; photo jsonb; route jsonb; proof jsonb; revision_id uuid;
 drawings jsonb:='{}'; numbers jsonb:='{}'; ids uuid[]:='{}'; expected uuid[]; actual uuid[];
 next_id uuid; prior rockdev.climbing_render_presentations; index_number integer:=0; problem jsonb;
BEGIN
 SELECT * INTO state FROM rockdev.climbing_render_states WHERE place_id=target FOR UPDATE;
 IF NOT FOUND OR state.revision=0 THEN RETURN; END IF;
 FOR photo IN SELECT value FROM jsonb_array_elements(state.manifest->'photos') LOOP
  ids:=array_append(ids,(photo->>'photoId')::uuid);
  IF jsonb_array_length(photo->'problemIds')=0 THEN CONTINUE; END IF;
  SELECT r.id,r.verification_result->'presentation' INTO revision_id,proof
   FROM rockdev.drawing_documents d JOIN rockdev.drawing_revisions r ON r.id=d.latest_verified_revision_id AND r.verified
   WHERE d.id=(photo->>'drawingId')::uuid;
  IF proof IS NULL OR proof->>'schemaVersion' IS DISTINCT FROM '5' OR proof#>>'{numbering,boulderId}' IS DISTINCT FROM target
   OR (proof#>>'{numbering,revision}')::bigint IS DISTINCT FROM state.revision
   OR (proof#>>'{numbering,offset}')::integer IS DISTINCT FROM (photo->>'offset')::integer THEN RETURN; END IF;
  SELECT array_agg(value::uuid ORDER BY value::uuid) INTO expected FROM jsonb_array_elements_text(photo->'problemIds');
  SELECT array_agg((value->>'lineId')::uuid ORDER BY (value->>'lineId')::uuid) INTO actual FROM jsonb_array_elements(proof->'routes');
  IF actual IS DISTINCT FROM expected THEN RETURN; END IF;
  drawings:=drawings||jsonb_build_object(photo->>'drawingId',revision_id);
  FOR route IN SELECT value FROM jsonb_array_elements(proof->'routes') LOOP
   numbers:=numbers||jsonb_build_object(route->>'lineId',(route->>'number')::integer);
  END LOOP;
  index_number:=index_number+jsonb_array_length(photo->'problemIds');
 END LOOP;
 FOR problem IN SELECT value FROM jsonb_array_elements(state.manifest->'undrawn') LOOP
  index_number:=index_number+1;numbers:=numbers||jsonb_build_object(problem#>>'{}',index_number);
 END LOOP;
 SELECT * INTO prior FROM rockdev.climbing_render_presentations WHERE id=state.presentation_id;
 IF prior.revision=state.revision AND prior.photo_ids=ids AND prior.drawing_revisions=drawings AND prior.numbers=numbers THEN RETURN; END IF;
 INSERT INTO rockdev.climbing_render_presentations(place_id,revision,photo_ids,drawing_revisions,numbers)
  VALUES(target,state.revision,ids,drawings,numbers) RETURNING id INTO next_id;
 UPDATE rockdev.climbing_render_states SET presentation_id=next_id WHERE place_id=target;
 PERFORM rockdev.climbing_media_changed(binding.id) FROM rockdev.climbing_media_bindings binding WHERE binding.canonical_id=target;
END $$;

CREATE OR REPLACE VIEW rockdev.working_photo_numbering AS
 SELECT state.boulder_id,state.revision,(photo->>'photoId')::uuid photo_id,(photo->>'drawingId')::uuid drawing_document_id,
 (photo->>'offset')::integer number_offset,photo->'problemIds' problem_ids
 FROM rockdev.boulder_numbering_state state CROSS JOIN LATERAL jsonb_array_elements(state.manifest->'photos') photo
 WHERE NOT EXISTS(SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND configured)
 UNION ALL SELECT state.place_id::uuid,state.revision,(photo->>'photoId')::uuid,(photo->>'drawingId')::uuid,
 (photo->>'offset')::integer,photo->'problemIds' FROM rockdev.climbing_render_states state
 CROSS JOIN LATERAL jsonb_array_elements(state.manifest->'photos') photo
 WHERE EXISTS(SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND configured);
CREATE OR REPLACE VIEW rockdev.presented_drawing_revisions AS
 SELECT (drawing.key)::uuid drawing_document_id,(drawing.value#>>'{}')::uuid revision_id
 FROM rockdev.boulder_numbering_state state JOIN rockdev.boulder_presentation_snapshots snapshot ON snapshot.id=state.presentation_id
 CROSS JOIN LATERAL jsonb_each(snapshot.drawing_revisions) drawing
 WHERE NOT EXISTS(SELECT 1 FROM rockdev.climbing_render_states native JOIN rockdev.climbing_media_bindings binding ON binding.canonical_id=native.place_id
  WHERE binding.id=state.boulder_id AND native.presentation_id IS NOT NULL)
 UNION ALL SELECT (drawing.key)::uuid,(drawing.value#>>'{}')::uuid FROM rockdev.climbing_render_states state
 JOIN rockdev.climbing_render_presentations snapshot ON snapshot.id=state.presentation_id CROSS JOIN LATERAL jsonb_each(snapshot.drawing_revisions) drawing;
CREATE VIEW rockdev.climbing_presented_photos AS
 SELECT unnest(snapshot.photo_ids) photo_id FROM rockdev.climbing_render_states state
 JOIN rockdev.climbing_render_presentations snapshot ON snapshot.id=state.presentation_id
 UNION SELECT p.id FROM rockdev.protected_photos p JOIN rockdev.photo_submissions s ON s.id=p.submission_id
 JOIN rockdev.climbing_media_bindings binding ON binding.id=s.boulder_id
 WHERE p.publication_state='ACTIVE' AND s.archived_at IS NULL AND NOT EXISTS(
  SELECT 1 FROM rockdev.climbing_render_states native WHERE native.place_id=binding.canonical_id AND native.presentation_id IS NOT NULL);
DO $$ DECLARE definition text; BEGIN
 SELECT pg_get_viewdef('rockdev.current_problem_numbers'::regclass,true) INTO definition;
 EXECUTE 'CREATE VIEW rockdev.legacy_problem_numbers AS '||definition;
END $$;
CREATE OR REPLACE VIEW rockdev.current_problem_numbers AS
 SELECT legacy.* FROM rockdev.legacy_problem_numbers legacy WHERE NOT EXISTS(SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND configured)
 UNION ALL SELECT key::uuid problem_id,value::integer number FROM rockdev.climbing_render_states state
 JOIN rockdev.climbing_render_presentations snapshot ON snapshot.id=state.presentation_id CROSS JOIN LATERAL jsonb_each_text(snapshot.numbers)
 WHERE key~'^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$';
DO $$ DECLARE definition text; BEGIN
 SELECT pg_get_functiondef('rockdev.promote_boulder_presentation(uuid)'::regprocedure) INTO definition;
 definition:=regexp_replace(definition,'THEN RETURN; END IF;','THEN PERFORM rockdev.promote_climbing_render(target::text); RETURN; END IF;');
 EXECUTE definition;
END $$;
REVOKE ALL ON rockdev.climbing_render_states,rockdev.climbing_render_generations,rockdev.climbing_render_presentations,rockdev.climbing_presented_photos,rockdev.legacy_problem_numbers FROM PUBLIC;
REVOKE ALL ON FUNCTION rockdev.promote_climbing_render(text) FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE ON rockdev.climbing_render_states TO rockdev_api;
GRANT SELECT,INSERT ON rockdev.climbing_render_generations TO rockdev_api;
GRANT SELECT ON rockdev.climbing_render_presentations,rockdev.climbing_presented_photos TO rockdev_api,rockdev_operator;
GRANT EXECUTE ON FUNCTION rockdev.promote_climbing_render(text) TO rockdev_api;
