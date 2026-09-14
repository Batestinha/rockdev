-- Read-only host admission can observe cleanup completion without learning object paths.
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT(pack_id,object_kind,phase) ON rockdev.map_pack_retention_evidence,
      rockdev.map_pack_retention_evidence_v2 TO rockdev_api;
  END IF;
END $$;
