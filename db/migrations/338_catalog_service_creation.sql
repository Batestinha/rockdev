ALTER TABLE rockdev.development_place_containers DROP CONSTRAINT development_place_containers_created_by_service_check,
 ADD CONSTRAINT development_place_containers_created_by_service_check CHECK(created_by_service IN('rockdev.terrain-detector-worker','rockdev.catalog-import')),
 DROP CONSTRAINT place_service_publication_actor,
 ADD CONSTRAINT place_service_publication_actor CHECK(
  (created_by_service IS NULL AND projection_actor_user_id IS NULL) OR
  (created_by_service='rockdev.terrain-detector-worker' AND projection_actor_user_id IS NOT NULL) OR
  (created_by_service='rockdev.catalog-import' AND projection_actor_user_id IS NULL));
CREATE FUNCTION rockdev.catalog_place_creator() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.created_by IS NULL AND NEW.created_by_service IS NULL AND current_setting('rockdev.actor_service',true)='rockdev.catalog-import' THEN
  NEW.created_by_service:='rockdev.catalog-import';
 END IF; RETURN NEW;
END $$;
CREATE TRIGGER catalog_place_creator BEFORE INSERT ON rockdev.development_place_containers FOR EACH ROW EXECUTE FUNCTION rockdev.catalog_place_creator();
