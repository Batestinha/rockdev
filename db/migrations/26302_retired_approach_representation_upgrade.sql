-- Migration 264 also versions the current representation of retained retired
-- approaches. Keep the original migration and all historical hashes unchanged.
-- Only the table owner, before 264 is recorded, may perform that exact v2 -> v3
-- projection with its already-inserted immutable journal row. Retirement,
-- timestamps, identities, coordinates and every other detail remain unchanged.
CREATE OR REPLACE FUNCTION rockdev.protect_shared_approach_current()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$ BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'shared approaches use retained retirement records'; END IF;
  IF OLD.retired_at IS NOT NULL AND NEW IS DISTINCT FROM OLD THEN
    IF current_user=pg_get_userbyid((SELECT relowner FROM pg_class WHERE oid='rockdev.shared_approaches'::regclass))
      AND to_jsonb(OLD)->>'access_schema_version'='2'
      AND to_jsonb(NEW)->>'access_schema_version'='3'
      AND NEW.record_revision=OLD.record_revision+1
      AND (to_jsonb(NEW)-ARRAY['payload','record_revision','access_schema_version'])
        =(to_jsonb(OLD)-ARRAY['payload','record_revision','access_schema_version'])
      AND NEW.payload=jsonb_set(OLD.payload,'{paths}',(
        SELECT coalesce(jsonb_agg(path.value-'entryPointId' ORDER BY path.ordinal),'[]'::jsonb)
        FROM jsonb_array_elements(OLD.payload->'paths') WITH ORDINALITY path(value,ordinal)
      ),false)
      AND NOT EXISTS(SELECT 1 FROM rockdev.schema_migrations WHERE version='264_entry_free_shared_access_v3.sql')
      AND EXISTS(SELECT 1 FROM rockdev.shared_approach_revisions history
        WHERE history.approach_id=NEW.id AND history.record_revision=NEW.record_revision
          AND history.actor_user_id=OLD.created_by
          AND history.mutation_id=md5('rockdev-access-v3:'||OLD.id::text)::uuid
          AND history.payload=NEW.payload
          AND history.payload_sha256=rockdev.canonical_json_sha256(NEW.payload)) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'shared approach retirement is permanent';
  END IF;
  IF NEW.id<>OLD.id OR NEW.created_by<>OLD.created_by OR NEW.created_at<>OLD.created_at
    OR NEW.record_revision<>OLD.record_revision+1 THEN RAISE EXCEPTION 'shared approach identity and journal sequence are protected'; END IF;
  NEW.updated_at:=clock_timestamp();RETURN NEW;
END $$;
