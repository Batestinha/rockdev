-- Admit physical field-v4 and offline-v5 after the immutable client retirement.
-- Retained older field work stays blocked; only evidence-backed closure is allowed.
CREATE OR REPLACE FUNCTION rockdev.guard_active_client_write()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, rockdev AS $$
DECLARE
  cutoff uuid;
  item jsonb;
  retired boolean;
BEGIN
  SELECT retirement_id INTO cutoff FROM rockdev.active_client_retirement_fence WHERE singleton FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'active client retirement fence is missing'; END IF;
  IF cutoff IS NOT NULL THEN
    -- Closing retained projects is an administrative transition, not client work.
    -- Their existing audit/ledger triggers still validate the exact retirement.
    IF TG_TABLE_SCHEMA = 'rockdev' AND TG_OP = 'UPDATE' THEN
      IF TG_TABLE_NAME = 'mergin_projects'
        AND to_jsonb(OLD)->'disabled_at' = 'null'::jsonb
        AND to_jsonb(NEW)->'disabled_at' <> 'null'::jsonb
        AND to_jsonb(NEW)->'enabled' = 'false'::jsonb
        AND (to_jsonb(NEW) - ARRAY['enabled','disabled_at','disabled_by_user_id','disable_reason','disable_audit_event_id'])
          = (to_jsonb(OLD) - ARRAY['enabled','disabled_at','disabled_by_user_id','disable_reason','disable_audit_event_id']) THEN
        RETURN NEW;
      END IF;
      IF TG_TABLE_NAME = 'mergin_project_memberships'
        AND to_jsonb(OLD)->'active' = 'true'::jsonb
        AND to_jsonb(NEW)->'active' = 'false'::jsonb
        AND (to_jsonb(NEW) - ARRAY['active','revoked_at','revoked_by_user_id','revocation_reason','revocation_audit_event_id','revocation_operation_id'])
          = (to_jsonb(OLD) - ARRAY['active','revoked_at','revoked_by_user_id','revocation_reason','revocation_audit_event_id','revocation_operation_id']) THEN
        RETURN NEW;
      END IF;
    END IF;
    IF TG_TABLE_SCHEMA = 'rockdev' AND TG_TABLE_NAME = 'field_project_route_events'
      AND TG_OP = 'INSERT' AND to_jsonb(NEW)->'accepts_new_work' = 'false'::jsonb THEN
      RETURN NEW;
    END IF;
    FOREACH item IN ARRAY ARRAY[
      CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) ELSE NULL END,
      CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) ELSE NULL END
    ] LOOP
      IF item IS NULL THEN CONTINUE; END IF;
      CASE TG_ARGV[0]
        WHEN 'RETIRED' THEN retired := true;
        WHEN 'FIELD_SCHEMA' THEN retired := coalesce(item->>'field_schema_version','') <> 'rockdev-field-v4';
        WHEN 'PROJECT' THEN
          SELECT project.field_schema_version <> 'rockdev-field-v4' INTO retired
          FROM rockdev.mergin_projects AS project WHERE project.id = item->>TG_ARGV[1];
        WHEN 'SYNC' THEN retired := coalesce(item->>'sync_schema_version','') <> '5';
        WHEN 'BATCH' THEN
          SELECT batch.sync_schema_version <> 5 INTO retired FROM rockdev.offline_sync_batches AS batch
          WHERE batch.id = (item->>'batch_id')::uuid;
        WHEN 'REVIEW' THEN retired := item->>'review_policy_version' IS DISTINCT FROM '2' OR item->'potential' <> 'null'::jsonb;
        WHEN 'BOULDER' THEN retired := item->>'place_epoch' IS DISTINCT FROM '2';
        WHEN 'MAP_RETENTION' THEN retired := TG_OP <> 'INSERT' OR item->>'state' NOT IN ('EXPIRED', 'PURGED');
        WHEN 'DRAWING_JOB' THEN retired := rockdev.is_legacy_drawpile_aggregate((item->>'drawing_document_id')::uuid);
        WHEN 'DRAWING_BUNDLE' THEN
          SELECT rockdev.is_legacy_drawpile_aggregate(bundle.drawing_document_id) INTO retired
          FROM rockdev.drawing_export_bundles AS bundle WHERE bundle.id = (item->>'bundle_id')::uuid;
        WHEN 'DRAWING_EXECUTION' THEN
          SELECT rockdev.is_legacy_drawpile_aggregate(execution.aggregate_id) INTO retired
          FROM rockdev.adapter_command_executions AS execution WHERE execution.idempotency_key = item->>'idempotency_key';
        WHEN 'DRAWING_AGGREGATE' THEN retired := rockdev.is_legacy_drawpile_aggregate((item->>'aggregate_id')::uuid);
        WHEN 'DRAWING' THEN
          SELECT EXISTS (SELECT 1 FROM rockdev.protected_photos AS photo
            JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
            JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
            WHERE photo.id = (item->>'photo_id')::uuid AND boulder.place_epoch <> 2) INTO retired;
        WHEN 'OUTBOX' THEN retired := item->>'topic' LIKE 'drawpile.%'
          AND rockdev.is_legacy_drawpile_aggregate((item->>'aggregate_id')::uuid);
        ELSE RAISE EXCEPTION 'unknown active client retirement guard';
      END CASE;
      IF retired THEN RAISE EXCEPTION 'retired Rockdev client write: %', TG_TABLE_NAME; END IF;
    END LOOP;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION rockdev.guard_active_client_write() FROM PUBLIC;
