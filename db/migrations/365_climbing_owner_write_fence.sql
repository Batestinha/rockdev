-- Once the shared owner is enabled, old adapters and specialist jobs must not
-- commit a second climbing truth. Their drafts/outboxes remain retained until
-- transported to the owner. This fence is independent of the HTTP process.
CREATE FUNCTION rockdev.require_legacy_climbing_authority() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND configured) THEN
  RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='Climbing changes must be committed by Rockexplorer';
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION rockdev.require_legacy_climbing_authority() FROM PUBLIC;
DO $$
DECLARE relation text;
BEGIN
 FOREACH relation IN ARRAY ARRAY['boulders','development_place_containers','undrawn_problems',
   'topo_lines','shared_approaches','access_parkings','access_parking_place_links',
   'subject_characteristics','catalog_source_landmarks','catalog_source_bindings','catalog_area_aliases',
   'geographic_grouping_policy_revisions','boulder_numbering_state','boulder_photo_orders'] LOOP
  EXECUTE format('CREATE TRIGGER climbing_owner_write_fence BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.require_legacy_climbing_authority()',relation);
 END LOOP;
END $$;
