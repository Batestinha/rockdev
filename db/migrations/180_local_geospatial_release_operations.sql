-- Owner-operated container releases have their own provenance, never a borrowed
-- Platform user UUID. Browser/API mutations continue to require their user actor.
CREATE TABLE rockdev.local_geospatial_release_operations (
  id uuid PRIMARY KEY,release_id text NOT NULL,source_commit text NOT NULL,source_tree text NOT NULL,
  command_sha256 text NOT NULL UNIQUE,command jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK(source_commit ~ '^[a-f0-9]{40}$' AND source_tree ~ '^[a-f0-9]{40}$' AND command_sha256 ~ '^[a-f0-9]{64}$')
);
CREATE TRIGGER local_geospatial_release_operations_immutable BEFORE UPDATE OR DELETE ON rockdev.local_geospatial_release_operations
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER local_geospatial_release_operations_no_truncate BEFORE TRUNCATE ON rockdev.local_geospatial_release_operations
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
REVOKE ALL ON rockdev.local_geospatial_release_operations FROM PUBLIC;

CREATE FUNCTION rockdev.local_geospatial_release_actor() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
DECLARE actor text:=to_jsonb(NEW)->>TG_ARGV[0]; operation uuid;
BEGIN
  IF actor IS NULL THEN
    operation:=nullif(current_setting('rockdev.local_geospatial_release_operation',true),'')::uuid;
    IF current_user<>'rockdev_owner' OR operation IS NULL THEN
      RAISE EXCEPTION 'Null actors require an audited Rockdev owner release operation';
    END IF;
    NEW.release_operation_id:=operation;
  ELSIF NEW.release_operation_id IS NOT NULL THEN
    RAISE EXCEPTION 'Human and release operator attribution are separate';
  END IF;
  RETURN NEW;
END $fn$;
DO $$ DECLARE entry text[]; BEGIN
  FOREACH entry SLICE 1 IN ARRAY ARRAY[
    ['scanning_plan_revisions','actor_user_id'],['scanning_executions','applied_by'],
    ['scanning_commands','actor_user_id'],['lneg_carta_releases','created_by'],
    ['lneg_carta_activations','actor_user_id']
  ] LOOP
    EXECUTE format('ALTER TABLE rockdev.%I ALTER COLUMN %I DROP NOT NULL, ADD COLUMN release_operation_id uuid REFERENCES rockdev.local_geospatial_release_operations(id)',entry[1],entry[2]);
    EXECUTE format('ALTER TABLE rockdev.%I ADD CONSTRAINT %I CHECK ((%I IS NULL) = (release_operation_id IS NOT NULL))',entry[1],entry[1]||'_actor_kind',entry[2]);
    EXECUTE format('CREATE TRIGGER release_actor BEFORE INSERT ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.local_geospatial_release_actor(%L)',entry[1],entry[2]);
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT ON rockdev.local_geospatial_release_operations TO rockdev_api;
  END IF;
END $$;
