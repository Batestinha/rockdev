DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
   GRANT SELECT,INSERT ON rockdev.discovery_place_reviews TO rockdev_api;
 END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_operator') THEN
   GRANT SELECT ON rockdev.discovery_place_reviews TO rockdev_operator;
 END IF;
END $$;

-- Every existing place writer must honor the evidence guard without needing
-- access to review notes or permission to change the binding.
ALTER FUNCTION rockdev.protect_reviewed_discovery_place() SECURITY DEFINER;
REVOKE ALL ON FUNCTION rockdev.protect_reviewed_discovery_place() FROM PUBLIC;
REVOKE ALL ON FUNCTION rockdev.validate_discovery_place_review() FROM PUBLIC;
