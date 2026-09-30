-- NOTIFY is delivered only when the command's transaction commits. It is a
-- hint to the existing durable worker, never a second command queue.
CREATE FUNCTION rockdev.notify_drawpile_committed_work() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.topic IN ('drawpile.document.provision','drawpile.route_layer.create',
    'drawpile.route_layer.rename','drawpile.topo_contribution.replay') THEN
    PERFORM pg_catalog.pg_notify('rockdev_drawpile_work','');
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.notify_drawpile_committed_work() FROM PUBLIC;
CREATE TRIGGER drawpile_committed_work_wake AFTER INSERT ON rockdev.outbox
FOR EACH ROW EXECUTE FUNCTION rockdev.notify_drawpile_committed_work();

-- Reuse the ordered collaboration stream when provisioning becomes available
-- or a verified revision changes. The client still reads authoritative state;
-- an event does not assert that a problem has visible pixels or is complete.
CREATE FUNCTION rockdev.notify_drawpile_authoring_status() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE target_document uuid; target_line uuid; item record; next_sequence bigint;
BEGIN
  IF TG_TABLE_NAME='topo_lines' THEN
    IF OLD.drawpile_layer_id IS NOT DISTINCT FROM NEW.drawpile_layer_id THEN RETURN NEW; END IF;
    target_document:=NEW.drawing_document_id;target_line:=NEW.id;
  ELSE
    IF OLD.state IS NOT DISTINCT FROM NEW.state
      AND OLD.latest_verified_revision_id IS NOT DISTINCT FROM NEW.latest_verified_revision_id
      AND OLD.drawpile_session_ulid IS NOT DISTINCT FROM NEW.drawpile_session_ulid THEN RETURN NEW; END IF;
    target_document:=NEW.id;
  END IF;
  FOR item IN SELECT line.id,line.created_by,submission.boulder_id
    FROM rockdev.topo_lines line
    JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
    JOIN rockdev.protected_photos photo ON photo.id=document.photo_id
    JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
    WHERE line.drawing_document_id=target_document AND (target_line IS NULL OR line.id=target_line)
    ORDER BY line.id
  LOOP
    INSERT INTO rockdev.collaboration_place_sequences(place_id,last_sequence) VALUES(item.boulder_id,1)
    ON CONFLICT(place_id) DO UPDATE SET last_sequence=rockdev.collaboration_place_sequences.last_sequence+1
    RETURNING last_sequence INTO next_sequence;
    INSERT INTO rockdev.collaboration_events(place_id,sequence,event_kind,record_kind,record_id,actor_user_id)
    VALUES(item.boulder_id,next_sequence,'TOPO_STATUS','PROBLEM',item.id,item.created_by);
    PERFORM pg_catalog.pg_notify('rockdev_collaboration',item.boulder_id::text);
  END LOOP;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.notify_drawpile_authoring_status() FROM PUBLIC;
CREATE TRIGGER drawpile_layer_ready_event AFTER UPDATE OF drawpile_layer_id ON rockdev.topo_lines
FOR EACH ROW EXECUTE FUNCTION rockdev.notify_drawpile_authoring_status();
CREATE TRIGGER drawpile_document_status_event
AFTER UPDATE OF state,drawpile_session_ulid,latest_verified_revision_id ON rockdev.drawing_documents
FOR EACH ROW EXECUTE FUNCTION rockdev.notify_drawpile_authoring_status();
