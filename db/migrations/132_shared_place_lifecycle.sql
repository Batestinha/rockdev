-- Active work has four stages. Historical enum values and immutable evidence are
-- retained; they cannot be assigned to an active place or restored as active work.
ALTER TABLE rockdev.development_place_containers ADD CONSTRAINT current_place_lifecycle
 CHECK (tombstoned_at IS NOT NULL OR lifecycle::text IN ('POTENTIAL_UNVISITED','BUSTED','DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED'));
ALTER TABLE rockdev.boulders ADD CONSTRAINT current_boulder_lifecycle
 CHECK (place_epoch<>2 OR tombstoned_at IS NOT NULL OR (archived_at IS NULL AND standalone_lifecycle::text IN ('POTENTIAL_UNVISITED','BUSTED','DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED')));

CREATE TABLE rockdev.discovery_place_reviews (
 object_id uuid PRIMARY KEY REFERENCES rockdev.discovery_objects(id),
 candidate_id uuid NOT NULL REFERENCES rockdev.discovery_candidates(id),
 place_id uuid NOT NULL UNIQUE,
 place_kind text NOT NULL CHECK(place_kind IN ('REGION','BOULDER')),
 request_id uuid NOT NULL UNIQUE,
 request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[a-f0-9]{64}$'),
 actor_user_id uuid NOT NULL,
 reason text NOT NULL,
 response_snapshot jsonb NOT NULL,
 reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER discovery_place_review_immutable BEFORE UPDATE OR DELETE ON rockdev.discovery_place_reviews
 FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER discovery_place_review_no_truncate BEFORE TRUNCATE ON rockdev.discovery_place_reviews
 FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE FUNCTION rockdev.validate_discovery_place_review() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM rockdev.discovery_candidates WHERE id=NEW.candidate_id AND object_id=NEW.object_id) THEN
   RAISE EXCEPTION 'discovery candidate does not belong to the reviewed object';
 END IF;
 IF NEW.place_kind='BOULDER' THEN
   IF NOT EXISTS(SELECT 1 FROM rockdev.boulders WHERE id=NEW.place_id AND place_epoch=2 AND tombstoned_at IS NULL) THEN
     RAISE EXCEPTION 'reviewed Boulder is unavailable';
   END IF;
 ELSE
   IF NOT EXISTS(SELECT 1 FROM rockdev.development_place_containers WHERE id=NEW.place_id AND kind='REGION' AND tombstoned_at IS NULL) THEN
     RAISE EXCEPTION 'reviewed search area is unavailable';
   END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER discovery_place_review_binding BEFORE INSERT ON rockdev.discovery_place_reviews
 FOR EACH ROW EXECUTE FUNCTION rockdev.validate_discovery_place_review();
CREATE FUNCTION rockdev.protect_reviewed_discovery_place() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM rockdev.discovery_place_reviews WHERE place_id=OLD.id) AND
   (TG_OP='DELETE' OR NEW.tombstoned_at IS NOT NULL) THEN
   RAISE EXCEPTION 'reviewed places retain discovery evidence; use the Busted lifecycle instead';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER protect_discovery_container BEFORE UPDATE OF tombstoned_at OR DELETE ON rockdev.development_place_containers
 FOR EACH ROW EXECUTE FUNCTION rockdev.protect_reviewed_discovery_place();
CREATE TRIGGER protect_discovery_boulder BEFORE UPDATE OF tombstoned_at OR DELETE ON rockdev.boulders
 FOR EACH ROW EXECUTE FUNCTION rockdev.protect_reviewed_discovery_place();
