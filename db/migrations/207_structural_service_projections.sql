-- Structural Rockdev mutations keep their human actor in a transactional
-- outbox. The service publisher captures current state before native delivery.
ALTER TABLE rockdev.service_projection_ledger_v6
  DROP CONSTRAINT service_projection_ledger_v6_origin_check,
  ADD CONSTRAINT service_projection_ledger_v6_origin_check
    CHECK(origin IN ('FIELD_MUTATION','BASELINE','STRUCTURAL'));

CREATE TABLE rockdev.service_projection_dirty_v6 (
  record_kind text NOT NULL CHECK(record_kind IN ('PLACE','PROBLEM')),
  record_id uuid NOT NULL,
  place_id uuid NOT NULL,
  aggregate_revision bigint NOT NULL CHECK(aggregate_revision>0),
  actor_user_id uuid NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  processed_at timestamptz,
  PRIMARY KEY(record_kind,record_id)
);
CREATE INDEX service_projection_dirty_v6_pending_idx
  ON rockdev.service_projection_dirty_v6(changed_at,record_id) WHERE processed_at IS NULL;

CREATE FUNCTION rockdev.mark_structural_service_projection_v6() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor text:=coalesce(nullif(current_setting('rockdev.human_actor_id',true),''),
  nullif(current_setting('rockdev.structural_projection_actor_id',true),''));
  place uuid; revision bigint; kind text;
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
        AND OLD.tombstoned_at IS NOT DISTINCT FROM NEW.tombstoned_at THEN RETURN NEW; END IF;
    END IF;
    kind:='PLACE';place:=NEW.id;revision:=NEW.aggregate_revision;
  END IF;
  IF place IS NULL OR revision IS NULL THEN RETURN NEW; END IF;
  INSERT INTO rockdev.service_projection_dirty_v6
    (record_kind,record_id,place_id,aggregate_revision,actor_user_id)
    VALUES(kind,NEW.id,place,revision,actor::uuid)
    ON CONFLICT(record_kind,record_id) DO UPDATE SET
      place_id=excluded.place_id,aggregate_revision=excluded.aggregate_revision,
      actor_user_id=excluded.actor_user_id,changed_at=clock_timestamp(),processed_at=NULL;
  RETURN NEW;
END $$;
CREATE TRIGGER structural_projection_container_v6 AFTER INSERT OR UPDATE OF
  aggregate_revision,geometry_revision,tombstoned_at ON rockdev.development_place_containers
  FOR EACH ROW EXECUTE FUNCTION rockdev.mark_structural_service_projection_v6();
CREATE TRIGGER structural_projection_boulder_v6 AFTER INSERT OR UPDATE OF
  aggregate_revision,geometry_revision,tombstoned_at ON rockdev.boulders
  FOR EACH ROW EXECUTE FUNCTION rockdev.mark_structural_service_projection_v6();
CREATE TRIGGER structural_projection_problem_v6 AFTER INSERT OR UPDATE OF
  metadata_revision,state,archived_at ON rockdev.topo_lines
  FOR EACH ROW EXECUTE FUNCTION rockdev.mark_structural_service_projection_v6();
REVOKE ALL ON FUNCTION rockdev.mark_structural_service_projection_v6() FROM PUBLIC;
DO $grants$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_mergin_worker') THEN
    GRANT SELECT,UPDATE ON rockdev.service_projection_dirty_v6 TO rockdev_mergin_worker;
    GRANT INSERT ON rockdev.service_projection_ledger_v6 TO rockdev_mergin_worker;
    GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA rockdev TO rockdev_mergin_worker;
  END IF;
END $grants$;
