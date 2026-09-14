-- Route activation needs native intake status, not the retained field payload.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='rockdev_operator') THEN
    GRANT SELECT (project_id,project_version,field_schema_version,finalized_at,quarantined_count)
      ON rockdev.intake_batches TO rockdev_operator;
  END IF;
END $$;
