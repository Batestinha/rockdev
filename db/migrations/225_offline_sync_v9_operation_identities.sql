-- An operation identity belongs to its first account journal across every
-- operation kind. Domain transactions and receipts may be recovered separately.
CREATE TABLE rockdev.offline_sync_operation_identities_v9 (
  actor_user_id uuid NOT NULL,operation_id uuid NOT NULL,
  batch_id uuid NOT NULL REFERENCES rockdev.offline_sync_batches_v9(batch_id) ON DELETE RESTRICT,
  request jsonb NOT NULL CHECK(jsonb_typeof(request)='object'),
  registered_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(actor_user_id,operation_id)
);
-- Keep earlier batches and receipts intact. The earliest accepted request is
-- the identity baseline; historical rejected attempts remain evidence.
INSERT INTO rockdev.offline_sync_operation_identities_v9(actor_user_id,operation_id,batch_id,request,registered_at)
SELECT DISTINCT ON(batch.actor_user_id,(operation->>'operationId')::uuid)
  batch.actor_user_id,(operation->>'operationId')::uuid,batch.batch_id,operation,batch.accepted_at
FROM rockdev.offline_sync_batches_v9 batch,
  LATERAL jsonb_array_elements(batch.payload->'operations') operation
ORDER BY batch.actor_user_id,(operation->>'operationId')::uuid,batch.accepted_at,batch.batch_id;

CREATE FUNCTION rockdev.guard_offline_operation_identity_v9() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $guard$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM rockdev.offline_sync_batches_v9 batch,
    LATERAL jsonb_array_elements(batch.payload->'operations') operation
    WHERE batch.batch_id=NEW.batch_id AND batch.actor_user_id=NEW.actor_user_id
      AND operation->>'operationId'=NEW.operation_id::text AND operation=NEW.request) THEN
    RAISE EXCEPTION 'Offline operation identity must bind its original account journal request';
  END IF;
  RETURN NEW;
END $guard$;
CREATE TRIGGER offline_operation_identity_v9_binding BEFORE INSERT ON rockdev.offline_sync_operation_identities_v9
  FOR EACH ROW EXECUTE FUNCTION rockdev.guard_offline_operation_identity_v9();
CREATE TRIGGER offline_operation_identity_v9_immutable BEFORE UPDATE OR DELETE ON rockdev.offline_sync_operation_identities_v9
  FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER offline_operation_identity_v9_no_truncate BEFORE TRUNCATE ON rockdev.offline_sync_operation_identities_v9
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();
REVOKE ALL ON rockdev.offline_sync_operation_identities_v9 FROM PUBLIC;
REVOKE ALL ON FUNCTION rockdev.guard_offline_operation_identity_v9() FROM PUBLIC;
DO $grants$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT ON rockdev.offline_sync_operation_identities_v9 TO rockdev_api;
  END IF;
END $grants$;
