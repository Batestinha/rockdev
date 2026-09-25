-- The original trigger's local place_id collides with the sequence table column.
-- Replace the function in place; existing trigger bindings continue to use it.
CREATE OR REPLACE FUNCTION rockdev.collaboration_topo_status_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE target_place_id uuid; next_sequence bigint;
BEGIN
  IF TG_OP='UPDATE' AND OLD.released_at IS NOT DISTINCT FROM NEW.released_at
    AND OLD.websocket_connection_id IS NOT DISTINCT FROM NEW.websocket_connection_id THEN
    RETURN NEW;
  END IF;
  SELECT submission.boulder_id INTO target_place_id
  FROM rockdev.topo_lines line
  JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
  JOIN rockdev.protected_photos photo ON photo.id=document.photo_id
  JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
  WHERE line.id=NEW.topo_line_id;
  IF target_place_id IS NULL THEN RETURN NEW; END IF;
  INSERT INTO rockdev.collaboration_place_sequences(place_id,last_sequence) VALUES(target_place_id,1)
  ON CONFLICT(place_id) DO UPDATE SET last_sequence=rockdev.collaboration_place_sequences.last_sequence+1
  RETURNING last_sequence INTO next_sequence;
  INSERT INTO rockdev.collaboration_events(place_id,sequence,event_kind,record_kind,record_id,actor_user_id)
  VALUES(target_place_id,next_sequence,'TOPO_STATUS','PROBLEM',NEW.topo_line_id,NEW.actor_user_id);
  PERFORM pg_catalog.pg_notify('rockdev_collaboration',target_place_id::text);
  RETURN NEW;
END $$;
