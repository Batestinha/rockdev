-- Native field files retain the actual owner event, including service changes.
-- A service event must never be attributed to a fabricated human identity.
ALTER TABLE rockdev.climbing_cache ADD COLUMN owner_provenance jsonb;
GRANT SELECT(id,canonical_problem_id,stable_code) ON rockdev.topo_lines TO rockdev_mergin_worker;
ALTER TABLE rockdev.service_projection_dirty_v6 ALTER COLUMN actor_user_id DROP NOT NULL;
ALTER TABLE rockdev.service_projection_ledger_v6 ALTER COLUMN actor_user_id DROP NOT NULL;
ALTER TABLE rockdev.intake_batches ALTER COLUMN actor_user_id DROP NOT NULL,
 ADD CONSTRAINT intake_actor_or_verified_service CHECK(actor_user_id IS NOT NULL OR coalesce(
  provenance_kind IN ('ROCKDEV_SERVICE_PROJECTION_NATIVE_V6','MERGIN_NATIVE_GPKG_V1')
  AND jsonb_array_length(payload->'publicationMarkers')=1
  AND payload#>>'{publicationMarkers,0,kind}'='SERVICE_PROJECTION_V6',false));
ALTER TABLE rockdev.service_projection_ledger_v6 ADD CONSTRAINT owner_projection_provenance
 CHECK(actor_user_id IS NOT NULL OR coalesce(snapshot->'ownerChange'->>'actor' IS NOT NULL
  AND snapshot->'ownerChange'->>'sequence' ~ '^[0-9]+$',false));

-- Keep all the native marker, digest, service identity and cursor checks. Only
-- compare the deliberately absent human identity with NULL-safe equality.
DO $$ DECLARE definition text; BEGIN
 SELECT pg_get_functiondef('rockdev.advance_mergin_project_cursor()'::regprocedure) INTO definition;
 IF position('projection.actor_user_id=NEW.actor_user_id' IN definition)=0 THEN
  RAISE EXCEPTION 'Expected native service echo actor check'; END IF;
 EXECUTE replace(definition,'projection.actor_user_id=NEW.actor_user_id','projection.actor_user_id IS NOT DISTINCT FROM NEW.actor_user_id');
END $$;

CREATE FUNCTION rockdev.climbing_field_projection_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE target uuid; parent uuid; kind text; actor uuid; attribution text;
BEGIN
 IF NEW.owner_provenance IS NULL OR NEW.id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR NEW.record->>'kind' NOT IN ('REGION','AREA','SECTOR','SEARCH_AREA','BOULDER','LOW_CLIFF','PROBLEM') THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND OLD.revision=NEW.revision AND OLD.owner_provenance IS NOT DISTINCT FROM NEW.owner_provenance THEN RETURN NEW; END IF;
 attribution:=NEW.owner_provenance->>'actor';
 IF attribution ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN actor:=attribution::uuid; END IF;
 kind:=CASE WHEN NEW.record->>'kind'='PROBLEM' THEN 'PROBLEM' ELSE 'PLACE' END;
 parent:=CASE WHEN kind='PROBLEM' THEN (NEW.record->>'parentId')::uuid ELSE NEW.id::uuid END;
 IF parent IS NULL THEN RETURN NEW; END IF;
 FOR target IN
  SELECT line.id FROM rockdev.topo_lines line WHERE kind='PROBLEM' AND line.canonical_problem_id=NEW.id
  UNION ALL SELECT NEW.id::uuid WHERE kind='PLACE' OR NOT EXISTS(
    SELECT 1 FROM rockdev.topo_lines line WHERE line.canonical_problem_id=NEW.id)
 LOOP
  INSERT INTO rockdev.service_projection_dirty_v6(record_kind,record_id,place_id,aggregate_revision,actor_user_id)
   VALUES(kind,target,parent,NEW.revision,actor)
   ON CONFLICT(record_kind,record_id) DO UPDATE SET place_id=excluded.place_id,
    aggregate_revision=excluded.aggregate_revision,actor_user_id=excluded.actor_user_id,changed_at=clock_timestamp(),processed_at=NULL;
 END LOOP;
 RETURN NEW;
END $$;
CREATE TRIGGER climbing_field_projection_changed AFTER INSERT OR UPDATE OF revision,owner_provenance ON rockdev.climbing_cache
 FOR EACH ROW EXECUTE FUNCTION rockdev.climbing_field_projection_changed();
REVOKE ALL ON FUNCTION rockdev.climbing_field_projection_changed() FROM PUBLIC;
-- Replay the authenticated feed to attach provenance to retained revisions.
-- Existing cached values remain intact until the owner supplies the same bases.
UPDATE rockdev.climbing_cache_state SET through=0,ready=false WHERE configured;
