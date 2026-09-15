-- Per-schema defaults cannot remove PostgreSQL's global default PUBLIC EXECUTE.
-- Close future functions created by the migration owner in this dedicated DB.
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

REVOKE ALL ON FUNCTION
  rockdev.normalize_search_text(text),
  rockdev.valid_dgt_release_approval(jsonb),
  rockdev.guard_dgt_release_policy_actor()
FROM PUBLIC;

-- Existing API/map search grants remain. Mergin writes also evaluate the name
-- expression indexes. CHECK expressions require permission during preparation,
-- including the human-attribution branch that does not call the validator.
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_mergin_worker') THEN
    GRANT EXECUTE ON FUNCTION rockdev.normalize_search_text(text) TO rockdev_mergin_worker;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT EXECUTE ON FUNCTION rockdev.valid_dgt_release_approval(jsonb) TO rockdev_api;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_operator') THEN
    GRANT EXECUTE ON FUNCTION rockdev.valid_dgt_release_approval(jsonb) TO rockdev_operator;
  END IF;
END $$;
