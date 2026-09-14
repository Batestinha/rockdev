-- Pure canonicalization functions are needed by the invoker-rights publication
-- guard. This grants no access to rows or other application schemas.
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_map_pack_worker') THEN
    GRANT EXECUTE ON FUNCTION rockdev.canonical_json(jsonb),rockdev.canonical_json_sha256(jsonb) TO rockdev_map_pack_worker;
  END IF;
END $$;
