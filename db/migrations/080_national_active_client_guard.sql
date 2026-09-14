-- Accept national field/offline versions after legacy-client retirement.
-- The one-way retirement fence and every legacy evidence guard remain active.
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
    FOREACH item IN ARRAY ARRAY[
      CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) ELSE NULL END,
      CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) ELSE NULL END
    ] LOOP
      IF item IS NULL THEN CONTINUE; END IF;
      CASE TG_ARGV[0]
        WHEN 'RETIRED' THEN retired := true;
        WHEN 'FIELD_SCHEMA' THEN retired := coalesce(item->>'field_schema_version','') NOT IN ('rockdev-field-v2','rockdev-field-v3');
        WHEN 'PROJECT' THEN
          SELECT project.field_schema_version NOT IN ('rockdev-field-v2','rockdev-field-v3') INTO retired
          FROM rockdev.mergin_projects AS project WHERE project.id = item->>TG_ARGV[1];
        WHEN 'SYNC' THEN retired := coalesce(item->>'sync_schema_version','') NOT IN ('3','4');
        WHEN 'BATCH' THEN
          SELECT batch.sync_schema_version NOT IN (3,4) INTO retired FROM rockdev.offline_sync_batches AS batch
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
