-- The render sync rechecks every rendered place every 30 minutes. Finding that nothing changed used to lock the
-- place's cache row (FOR SHARE) and its render state (FOR UPDATE): ~1,400 row locks per pass for ~700 places, and a
-- full page image in the WAL for every page first touched after a checkpoint (11-10: a fifth of Rockdev's FPI bytes).
-- The recheck now reads first and locks only when it has something to write. Promotion's decision moves into one
-- function shared by the promotion itself and a read-only check, so the two cannot drift apart.

-- What promoting this render state would publish. ready is false where promotion must wait (a drawing whose verified
-- image does not prove exactly the planned numbering, routes and labels); nothing is read with a lock.
CREATE FUNCTION rockdev.climbing_render_promotion(state rockdev.climbing_render_states,
  OUT ready boolean,OUT ids uuid[],OUT drawings jsonb,OUT numbers jsonb,OUT labels jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE photo jsonb; route jsonb; proof jsonb; revision_id uuid; expected uuid[]; actual uuid[];
 index_number integer:=0; problem jsonb;
BEGIN
 ready:=false;ids:='{}';drawings:='{}';numbers:='{}';labels:='{}';
 FOR photo IN SELECT value FROM jsonb_array_elements(state.manifest->'photos') LOOP
  ids:=array_append(ids,(photo->>'photoId')::uuid);
  IF jsonb_array_length(photo->'problemIds')=0 THEN CONTINUE; END IF;
  SELECT r.id,r.verification_result->'presentation' INTO revision_id,proof
   FROM rockdev.drawing_documents d JOIN rockdev.drawing_revisions r ON r.id=d.latest_verified_revision_id AND r.verified
   WHERE d.id=(photo->>'drawingId')::uuid;
  IF proof IS NULL OR proof->>'schemaVersion' IS DISTINCT FROM '5' OR proof#>>'{numbering,boulderId}' IS DISTINCT FROM state.place_id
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
 ready:=true;
END $$;
REVOKE ALL ON FUNCTION rockdev.climbing_render_promotion(rockdev.climbing_render_states) FROM PUBLIC;

-- Same behaviour as 384: publish the verified presentation of the current render state, once.
CREATE OR REPLACE FUNCTION rockdev.promote_climbing_render(target text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE state rockdev.climbing_render_states; plan record; prior rockdev.climbing_render_presentations; next_id uuid;
BEGIN
 SELECT * INTO state FROM rockdev.climbing_render_states WHERE place_id=target FOR UPDATE;
 IF NOT FOUND OR state.revision=0 THEN RETURN; END IF;
 plan:=rockdev.climbing_render_promotion(state);
 IF NOT plan.ready THEN RETURN; END IF;
 SELECT * INTO prior FROM rockdev.climbing_render_presentations WHERE id=state.presentation_id;
 IF prior.revision=state.revision AND prior.photo_ids=plan.ids AND prior.drawing_revisions=plan.drawings AND prior.numbers=plan.numbers
  AND prior.labels=plan.labels THEN RETURN; END IF;
 INSERT INTO rockdev.climbing_render_presentations(place_id,revision,photo_ids,drawing_revisions,numbers,labels)
  VALUES(target,state.revision,plan.ids,plan.drawings,plan.numbers,plan.labels) RETURNING id INTO next_id;
 UPDATE rockdev.climbing_render_states SET presentation_id=next_id WHERE place_id=target;
 PERFORM rockdev.climbing_media_changed(binding.id) FROM rockdev.climbing_media_bindings binding WHERE binding.canonical_id=target;
END $$;
REVOKE ALL ON FUNCTION rockdev.promote_climbing_render(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rockdev.promote_climbing_render(text) TO rockdev_api;

-- Whether promote_climbing_render(target) would write anything now. Read-only: no row is locked.
CREATE FUNCTION rockdev.climbing_render_promotion_due(target text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE state rockdev.climbing_render_states; plan record; prior rockdev.climbing_render_presentations;
BEGIN
 SELECT * INTO state FROM rockdev.climbing_render_states WHERE place_id=target;
 IF NOT FOUND OR state.revision=0 THEN RETURN false; END IF;
 plan:=rockdev.climbing_render_promotion(state);
 IF NOT plan.ready THEN RETURN false; END IF;
 SELECT * INTO prior FROM rockdev.climbing_render_presentations WHERE id=state.presentation_id;
 RETURN NOT coalesce(prior.revision=state.revision AND prior.photo_ids=plan.ids AND prior.drawing_revisions=plan.drawings
  AND prior.numbers=plan.numbers AND prior.labels=plan.labels,false);
END $$;
REVOKE ALL ON FUNCTION rockdev.climbing_render_promotion_due(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rockdev.climbing_render_promotion_due(text) TO rockdev_api;
