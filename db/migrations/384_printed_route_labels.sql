-- A guide's printed problem labels ("1", "2'") are drawn in place of counted numbers when the
-- owner numbers a whole boulder as its guide does. The number stays the route's order and identity;
-- the label is what the image and lists show. Presentations without labels are unchanged.
ALTER TABLE rockdev.climbing_render_presentations ADD COLUMN labels jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE OR REPLACE VIEW rockdev.working_photo_numbering AS
 SELECT state.boulder_id,state.revision,(photo->>'photoId')::uuid photo_id,(photo->>'drawingId')::uuid drawing_document_id,
 (photo->>'offset')::integer number_offset,photo->'problemIds' problem_ids,NULL::jsonb labels
 FROM rockdev.boulder_numbering_state state CROSS JOIN LATERAL jsonb_array_elements(state.manifest->'photos') photo
 WHERE NOT EXISTS(SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND configured)
 UNION ALL SELECT state.place_id::uuid,state.revision,(photo->>'photoId')::uuid,(photo->>'drawingId')::uuid,
 (photo->>'offset')::integer,photo->'problemIds',photo->'labels' FROM rockdev.climbing_render_states state
 CROSS JOIN LATERAL jsonb_array_elements(state.manifest->'photos') photo
 WHERE EXISTS(SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND configured);

CREATE OR REPLACE FUNCTION rockdev.promote_climbing_render(target text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE state rockdev.climbing_render_states; photo jsonb; route jsonb; proof jsonb; revision_id uuid;
 drawings jsonb:='{}'; numbers jsonb:='{}'; labels jsonb:='{}'; ids uuid[]:='{}'; expected uuid[]; actual uuid[];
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
   OR (proof#>>'{numbering,offset}')::integer IS DISTINCT FROM (photo->>'offset')::integer
   -- The image must show exactly the labels planned for it, or none when none are planned.
   OR proof#>'{numbering,labels}' IS DISTINCT FROM photo->'labels' THEN RETURN; END IF;
  SELECT array_agg(value::uuid ORDER BY value::uuid) INTO expected FROM jsonb_array_elements_text(photo->'problemIds');
  SELECT array_agg((value->>'lineId')::uuid ORDER BY (value->>'lineId')::uuid) INTO actual FROM jsonb_array_elements(proof->'routes');
  IF actual IS DISTINCT FROM expected THEN RETURN; END IF;
  drawings:=drawings||jsonb_build_object(photo->>'drawingId',revision_id);
  FOR route IN SELECT value FROM jsonb_array_elements(proof->'routes') LOOP
   numbers:=numbers||jsonb_build_object(route->>'lineId',(route->>'number')::integer);
   IF route ? 'label' THEN labels:=labels||jsonb_build_object(route->>'lineId',route->>'label'); END IF;
  END LOOP;
  index_number:=index_number+jsonb_array_length(photo->'problemIds');
 END LOOP;
 FOR problem IN SELECT value FROM jsonb_array_elements(state.manifest->'undrawn') LOOP
  index_number:=index_number+1;numbers:=numbers||jsonb_build_object(problem#>>'{}',index_number);
  IF state.manifest->'labels' ? (problem#>>'{}') THEN
   labels:=labels||jsonb_build_object(problem#>>'{}',state.manifest#>>ARRAY['labels',problem#>>'{}']);
  END IF;
 END LOOP;
 SELECT * INTO prior FROM rockdev.climbing_render_presentations WHERE id=state.presentation_id;
 IF prior.revision=state.revision AND prior.photo_ids=ids AND prior.drawing_revisions=drawings AND prior.numbers=numbers
  AND prior.labels=labels THEN RETURN; END IF;
 INSERT INTO rockdev.climbing_render_presentations(place_id,revision,photo_ids,drawing_revisions,numbers,labels)
  VALUES(target,state.revision,ids,drawings,numbers,labels) RETURNING id INTO next_id;
 UPDATE rockdev.climbing_render_states SET presentation_id=next_id WHERE place_id=target;
 PERFORM rockdev.climbing_media_changed(binding.id) FROM rockdev.climbing_media_bindings binding WHERE binding.canonical_id=target;
END $$;

-- What lists show beside a problem: its printed label, where the boulder's presentation has one.
CREATE VIEW rockdev.current_problem_labels AS
 SELECT key::uuid problem_id,value label FROM rockdev.climbing_render_states state
 JOIN rockdev.climbing_render_presentations snapshot ON snapshot.id=state.presentation_id CROSS JOIN LATERAL jsonb_each_text(snapshot.labels)
 WHERE key~'^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$';

REVOKE ALL ON rockdev.current_problem_labels FROM PUBLIC;
REVOKE ALL ON FUNCTION rockdev.promote_climbing_render(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rockdev.promote_climbing_render(text) TO rockdev_api;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN GRANT SELECT ON rockdev.current_problem_labels TO rockdev_api; END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_operator') THEN GRANT SELECT ON rockdev.current_problem_labels TO rockdev_operator; END IF;
END $$;
