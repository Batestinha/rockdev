-- A human's pending metadata edit can reach the ordinary field projection once
-- the source supplies its boulder. Do not invent a human author for source-only
-- rows. Drawing attachment subsequently uses the normal topo projection.
CREATE FUNCTION rockdev.catalog_problem_projection_ready() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.boulder_id IS NOT NULL AND NEW.drawing_document_id IS NULL
    AND NEW.last_editor_id IS NOT NULL AND OLD.boulder_id IS DISTINCT FROM NEW.boulder_id THEN
  INSERT INTO rockdev.service_projection_dirty_v6(record_kind,record_id,place_id,actor_user_id,aggregate_revision)
   VALUES('PROBLEM',NEW.id,NEW.boulder_id,NEW.last_editor_id,NEW.revision)
   ON CONFLICT(record_kind,record_id) DO UPDATE SET place_id=excluded.place_id,
    actor_user_id=excluded.actor_user_id,aggregate_revision=excluded.aggregate_revision,
    changed_at=clock_timestamp(),processed_at=NULL;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER catalog_problem_projection_ready AFTER UPDATE OF boulder_id ON rockdev.undrawn_problems
 FOR EACH ROW EXECUTE FUNCTION rockdev.catalog_problem_projection_ready();
