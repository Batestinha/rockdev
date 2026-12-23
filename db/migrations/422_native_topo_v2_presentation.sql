-- Native boulders still use the boulder-wide numbering snapshot. V2 renders
-- restart at one on each photo, so add its verified offset for that snapshot.
CREATE OR REPLACE FUNCTION rockdev.promote_boulder_presentation(target uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE state rockdev.boulder_numbering_state; photo jsonb; route jsonb; proof jsonb; revision_id uuid;
 drawings jsonb:='{}'; numbers jsonb:='{}'; ids uuid[]:='{}'; expected uuid[]; actual uuid[];
 next_id uuid; prior rockdev.boulder_presentation_snapshots; index_number integer:=0; problem jsonb;
BEGIN IF EXISTS(SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND configured) THEN PERFORM rockdev.promote_climbing_render(target::text); RETURN; END IF;
 SELECT * INTO state FROM rockdev.boulder_numbering_state WHERE boulder_id=target FOR UPDATE;
 IF NOT FOUND OR state.revision=0 THEN RETURN; END IF;
 FOR photo IN SELECT value FROM jsonb_array_elements(state.manifest->'photos') LOOP
  ids:=array_append(ids,(photo->>'photoId')::uuid);
  IF jsonb_array_length(photo->'problemIds')=0 THEN CONTINUE; END IF;
  SELECT r.id,r.verification_result->'presentation' INTO revision_id,proof
   FROM rockdev.drawing_documents d JOIN rockdev.drawing_revisions r ON r.id=d.latest_verified_revision_id AND r.verified
   WHERE d.id=(photo->>'drawingId')::uuid;
  IF proof IS NULL OR NOT (proof @> '{"schemaVersion":5,"policy":"BOULDER_PHOTO_ORDER_V1"}' OR proof @> '{"schemaVersion":6,"policy":"ROCKSUITE_TOPO_V2"}') OR proof#>>'{numbering,boulderId}' IS DISTINCT FROM target::text
   OR (proof#>>'{numbering,revision}')::bigint IS DISTINCT FROM state.revision
   OR (proof#>>'{numbering,offset}')::integer IS DISTINCT FROM (photo->>'offset')::integer THEN RETURN; END IF;
  SELECT array_agg(value::uuid ORDER BY value::uuid) INTO expected FROM jsonb_array_elements_text(photo->'problemIds');
  SELECT array_agg((value->>'lineId')::uuid ORDER BY (value->>'lineId')::uuid) INTO actual FROM jsonb_array_elements(proof->'routes');
  IF actual IS DISTINCT FROM expected THEN RETURN; END IF;
  drawings:=drawings||jsonb_build_object(photo->>'drawingId',revision_id);
  FOR route IN SELECT value FROM jsonb_array_elements(proof->'routes') LOOP
   numbers:=numbers||jsonb_build_object(route->>'lineId',(route->>'number')::integer + CASE WHEN proof->>'schemaVersion'='6' THEN index_number ELSE 0 END);
  END LOOP;
  index_number:=index_number+jsonb_array_length(photo->'problemIds');
 END LOOP;
 FOR problem IN SELECT value FROM jsonb_array_elements(state.manifest->'undrawn') LOOP
  index_number:=index_number+1; numbers:=numbers||jsonb_build_object(problem#>>'{}',index_number);
 END LOOP;
 SELECT * INTO prior FROM rockdev.boulder_presentation_snapshots WHERE id=state.presentation_id;
 IF prior.numbering_revision=state.revision AND prior.photo_ids=ids AND prior.drawing_revisions=drawings AND prior.numbers=numbers THEN RETURN; END IF;
 INSERT INTO rockdev.boulder_presentation_snapshots(boulder_id,numbering_revision,photo_ids,drawing_revisions,numbers)
 VALUES(target,state.revision,ids,drawings,numbers) RETURNING id INTO next_id;
 UPDATE rockdev.boulder_numbering_state SET presentation_id=next_id WHERE boulder_id=target;
 UPDATE rockdev.catalog_projection_state SET generation=generation+1 WHERE singleton;
END $function$;
