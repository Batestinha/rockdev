-- Derived hierarchy and lifecycle changes are visible on every connected
-- API instance. A structural rename also advances the NAME field revision so
-- an older focused draft must resolve against the saved value.
ALTER TABLE rockdev.collaboration_events
  DROP CONSTRAINT collaboration_events_event_kind_check,
  ADD CONSTRAINT collaboration_events_event_kind_check
    CHECK(event_kind IN ('FOCUS','BLUR','COMMIT','TOPO_STATUS','STRUCTURAL'));

CREATE OR REPLACE FUNCTION rockdev.mark_structural_service_projection_v6() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor text:=coalesce(nullif(current_setting('rockdev.human_actor_id',true),''),
  nullif(current_setting('rockdev.structural_projection_actor_id',true),''));
  place uuid; revision bigint; kind text; next_sequence bigint; name_revision bigint;
BEGIN
  IF actor IS NULL OR current_setting('rockdev.collaboration_field_mutation',true)='on' THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME='topo_lines' THEN
    IF TG_OP='UPDATE' THEN
      IF OLD.metadata_revision=NEW.metadata_revision
        AND OLD.state IS NOT DISTINCT FROM NEW.state
        AND OLD.archived_at IS NOT DISTINCT FROM NEW.archived_at THEN RETURN NEW; END IF;
    END IF;
    SELECT submission.boulder_id INTO place FROM rockdev.drawing_documents document
      JOIN rockdev.protected_photos photo ON photo.id=document.photo_id
      JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
      WHERE document.id=NEW.drawing_document_id;
    kind:='PROBLEM';revision:=NEW.metadata_revision;
  ELSE
    IF TG_OP='UPDATE' THEN
      IF OLD.aggregate_revision=NEW.aggregate_revision
        AND OLD.geometry_revision=NEW.geometry_revision
        AND OLD.name IS NOT DISTINCT FROM NEW.name
        AND OLD.tombstoned_at IS NOT DISTINCT FROM NEW.tombstoned_at THEN RETURN NEW; END IF;
    END IF;
    kind:='PLACE';place:=NEW.id;revision:=NEW.aggregate_revision;
    IF TG_OP='UPDATE' AND OLD.name IS DISTINCT FROM NEW.name THEN
      INSERT INTO rockdev.collaboration_field_revisions(record_kind,record_id,field_key,revision)
        VALUES('PLACE',NEW.id,'NAME',2)
        ON CONFLICT(record_kind,record_id,field_key) DO UPDATE
          SET revision=rockdev.collaboration_field_revisions.revision+1
        RETURNING collaboration_field_revisions.revision INTO name_revision;
    END IF;
  END IF;
  IF place IS NULL OR revision IS NULL THEN RETURN NEW; END IF;
  INSERT INTO rockdev.service_projection_dirty_v6
    (record_kind,record_id,place_id,aggregate_revision,actor_user_id)
    VALUES(kind,NEW.id,place,revision,actor::uuid)
    ON CONFLICT(record_kind,record_id) DO UPDATE SET
      place_id=excluded.place_id,aggregate_revision=excluded.aggregate_revision,
      actor_user_id=excluded.actor_user_id,changed_at=clock_timestamp(),processed_at=NULL;
  INSERT INTO rockdev.collaboration_place_sequences(place_id,last_sequence) VALUES(place,1)
    ON CONFLICT(place_id) DO UPDATE
      SET last_sequence=rockdev.collaboration_place_sequences.last_sequence+1
    RETURNING last_sequence INTO next_sequence;
  INSERT INTO rockdev.collaboration_events
    (place_id,sequence,event_kind,record_kind,record_id,field_key,actor_user_id,revision)
    VALUES(place,next_sequence,'STRUCTURAL',kind,NEW.id,
      CASE WHEN name_revision IS NULL THEN NULL ELSE 'NAME' END,actor::uuid,name_revision);
  PERFORM pg_catalog.pg_notify('rockdev_collaboration',place::text);
  RETURN NEW;
END $$;

DROP TRIGGER structural_projection_container_v6 ON rockdev.development_place_containers;
CREATE TRIGGER structural_projection_container_v6 AFTER INSERT OR UPDATE OF
  aggregate_revision,geometry_revision,tombstoned_at,name ON rockdev.development_place_containers
  FOR EACH ROW EXECUTE FUNCTION rockdev.mark_structural_service_projection_v6();
DROP TRIGGER structural_projection_boulder_v6 ON rockdev.boulders;
CREATE TRIGGER structural_projection_boulder_v6 AFTER INSERT OR UPDATE OF
  aggregate_revision,geometry_revision,tombstoned_at,name ON rockdev.boulders
  FOR EACH ROW EXECUTE FUNCTION rockdev.mark_structural_service_projection_v6();
