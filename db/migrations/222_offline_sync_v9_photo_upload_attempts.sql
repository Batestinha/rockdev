-- Every expired transfer gets a fresh immutable intent while its journal
-- operation, actor and original request remain bound to their first identity.
CREATE TABLE rockdev.offline_photo_upload_attempts_v9 (
  batch_id uuid NOT NULL REFERENCES rockdev.offline_sync_batches_v9(batch_id) ON DELETE RESTRICT,
  operation_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  attempt_number integer NOT NULL CHECK (attempt_number BETWEEN 1 AND 10000),
  mutation_id uuid NOT NULL,
  upload_id uuid NOT NULL UNIQUE REFERENCES rockdev.photo_upload_intents(id) ON DELETE RESTRICT,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (actor_user_id, operation_id, attempt_number),
  UNIQUE (actor_user_id, mutation_id)
);
CREATE FUNCTION rockdev.guard_offline_photo_upload_attempt_v9() RETURNS trigger
LANGUAGE plpgsql SET search_path=rockdev,pg_catalog AS $function$
DECLARE operation jsonb; upload rockdev.photo_upload_intents%ROWTYPE; expected_boulder uuid;
BEGIN
  SELECT item INTO operation FROM rockdev.offline_sync_batches_v9 batch,
    LATERAL jsonb_array_elements(batch.payload->'operations') item
    WHERE batch.batch_id=NEW.batch_id AND batch.actor_user_id=NEW.actor_user_id
      AND item->>'operationId'=NEW.operation_id::text AND item->>'kind'='PHOTO_ADD';
  SELECT * INTO upload FROM rockdev.photo_upload_intents WHERE id=NEW.upload_id;
  IF operation IS NULL OR upload.id IS NULL OR upload.uploader_user_id<>NEW.actor_user_id OR upload.replacement_id IS NOT NULL OR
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
CREATE TRIGGER offline_photo_upload_attempt_v9_binding BEFORE INSERT ON rockdev.offline_photo_upload_attempts_v9
  FOR EACH ROW EXECUTE FUNCTION rockdev.guard_offline_photo_upload_attempt_v9();
CREATE TRIGGER offline_photo_upload_attempt_v9_immutable BEFORE UPDATE OR DELETE ON rockdev.offline_photo_upload_attempts_v9
  FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
REVOKE ALL ON rockdev.offline_photo_upload_attempts_v9 FROM PUBLIC;
DO $grants$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT ON rockdev.offline_photo_upload_attempts_v9 TO rockdev_api;
  END IF;
END $grants$;
