-- Bind normal replacement uploads and carried native problem branches to their original account journal.
CREATE OR REPLACE FUNCTION rockdev.guard_offline_photo_upload_attempt_v9() RETURNS trigger
LANGUAGE plpgsql SET search_path=rockdev,pg_catalog AS $function$
DECLARE operation jsonb; upload rockdev.photo_upload_intents%ROWTYPE; expected_boulder uuid; expected_replacement uuid;
BEGIN
  SELECT item INTO operation FROM rockdev.offline_sync_batches_v9 batch,
    LATERAL jsonb_array_elements(batch.payload->'operations') item
    WHERE batch.batch_id=NEW.batch_id AND batch.actor_user_id=NEW.actor_user_id
      AND item->>'operationId'=NEW.operation_id::text AND item->>'kind' IN ('PHOTO_ADD','PHOTO_REPLACEMENT');
  IF operation->>'kind'='PHOTO_REPLACEMENT' THEN
    SELECT id INTO expected_replacement FROM rockdev.photo_replacements WHERE actor_user_id=NEW.actor_user_id
      AND mutation_id=NEW.operation_id AND source_photo_id=(operation->>'sourcePhotoId')::uuid;
    IF expected_replacement IS NULL THEN RAISE EXCEPTION 'The original account replacement is required'; END IF;
  END IF;
  SELECT * INTO upload FROM rockdev.photo_upload_intents WHERE id=NEW.upload_id;
  IF operation IS NULL OR upload.id IS NULL OR upload.uploader_user_id<>NEW.actor_user_id OR upload.replacement_id IS DISTINCT FROM expected_replacement OR
    upload.mutation_id<>NEW.mutation_id OR upload.expected_sha256 IS DISTINCT FROM (operation->'photo'->>'sha256') OR
    upload.expected_byte_size IS DISTINCT FROM (operation->'photo'->>'byteSize')::bigint OR
    upload.expected_mime_type IS DISTINCT FROM (operation->'photo'->>'mimeType') OR
    upload.expected_width IS DISTINCT FROM (operation->'photo'->>'width')::integer OR
    upload.expected_height IS DISTINCT FROM (operation->'photo'->>'height')::integer OR
    upload.original_file_name IS DISTINCT FROM (operation->'photo'->>'fileName') OR
    upload.captured_at IS DISTINCT FROM (operation->'photo'->>'capturedAt')::timestamptz THEN
    RAISE EXCEPTION 'Offline photo attempt does not match its original actor and declared file';
  END IF;
  IF operation->'boulder'->>'referenceKind'='PLACE' THEN
    expected_boulder=(operation->'boulder'->>'placeId')::uuid;
  ELSE
    SELECT (receipt->>'recordId')::uuid INTO expected_boulder
      FROM rockdev.offline_sync_operation_receipts_v9 WHERE batch_id=NEW.batch_id AND status='APPLIED'
        AND receipt->>'localPlaceId'=operation->'boulder'->>'localPlaceId';
  END IF;
  IF expected_boulder IS NULL OR upload.boulder_id<>expected_boulder THEN
    RAISE EXCEPTION 'Offline photo attempt does not match its original Boulder';
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION rockdev.guard_offline_markup_recording_v9() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $guard$
DECLARE operation jsonb; original_photo uuid;
BEGIN
  SELECT item INTO operation FROM rockdev.offline_sync_batches_v9 batch,
    LATERAL jsonb_array_elements(batch.payload->'operations') item
    WHERE batch.batch_id=NEW.batch_id AND batch.actor_user_id=NEW.actor_user_id
      AND item->>'operationId'=NEW.operation_id::text AND item->>'kind'='TOPO_MARKUP';
  IF operation->'photo'->>'referenceKind'='PHOTO' THEN
    original_photo=(operation->'photo'->>'photoId')::uuid;
  ELSIF operation->'photo'->>'referenceKind'='JOURNAL_PHOTO' THEN
    SELECT (receipt.receipt->>'recordId')::uuid INTO original_photo
    FROM rockdev.offline_sync_operation_receipts_v9 receipt
    JOIN rockdev.offline_sync_batches_v9 batch ON batch.batch_id=receipt.batch_id
    WHERE batch.actor_user_id=NEW.actor_user_id AND batch.batch_id=(operation->'photo'->>'batchId')::uuid
      AND receipt.operation_id=(operation->'photo'->>'operationId')::uuid AND receipt.status='APPLIED'
      AND receipt.receipt->>'localPhotoId'=operation->'photo'->>'localPhotoId';
  END IF;
  IF original_photo IS NULL OR original_photo<>NEW.photo_id OR NOT EXISTS(
    SELECT 1 FROM rockdev.offline_markup_operations_v9 binding WHERE binding.actor_user_id=NEW.actor_user_id
      AND binding.operation_id=NEW.operation_id AND binding.batch_id=NEW.batch_id AND binding.request_sha256=NEW.request_sha256
  ) OR NOT EXISTS(
    SELECT 1 FROM rockdev.protected_photos photo
    JOIN rockdev.media_blobs blob ON blob.id=photo.blob_id
    JOIN rockdev.topo_lines line ON line.drawing_document_id=
      (SELECT id FROM rockdev.drawing_documents WHERE photo_id=photo.id)
    JOIN rockdev.drawing_revisions revision ON revision.id=NEW.base_revision_id
    JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
    WHERE photo.id=NEW.photo_id AND line.id=NEW.line_id AND line.created_by=NEW.actor_user_id
      AND photo.deleted_at IS NULL AND blob.purged_at IS NULL
      AND line.archived_at IS NULL AND document.archived_at IS NULL
      AND document.state='ACTIVE' AND document.export_freeze_state='EDITABLE'
      AND ((operation->'problemTarget' IS NULL AND line.mutation_id=NEW.operation_id) OR
        (operation->'problemTarget'->>'referenceKind'='REPLACEMENT_PROBLEM' AND EXISTS(
          SELECT 1 FROM rockdev.photo_replacement_line_versions version
          JOIN rockdev.photo_replacements replacement ON replacement.id=version.replacement_id
          JOIN rockdev.offline_sync_operation_identities_v9 identity ON identity.actor_user_id=replacement.actor_user_id
            AND identity.operation_id=replacement.mutation_id
          WHERE version.candidate_line_id=line.id AND version.source_line_id=(operation->'problemTarget'->>'sourceProblemId')::uuid
            AND replacement.actor_user_id=NEW.actor_user_id AND replacement.candidate_photo_id=photo.id
            AND replacement.mutation_id=(operation->'photo'->>'operationId')::uuid
            AND identity.batch_id=(operation->'photo'->>'batchId')::uuid AND identity.request->>'kind'='PHOTO_REPLACEMENT'
            AND replacement.state='REDRAWING' AND photo.publication_state='PENDING_REPLACEMENT')))
      AND blob.sha256=operation->'markup'->'image'->>'sha256'
      AND blob.width=(operation->'markup'->'image'->>'width')::integer
      AND blob.height=(operation->'markup'->'image'->>'height')::integer
      AND revision.drawing_document_id=document.id AND revision.verified
      AND revision.cut_session_ulid=document.drawpile_session_ulid) THEN
    RAISE EXCEPTION 'Offline markup must bind its original actor, photo, problem and verified base';
  END IF;
  RETURN NEW;
END $guard$;
