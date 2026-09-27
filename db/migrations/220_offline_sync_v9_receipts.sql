-- The original v9 request and each operation result survive a lost browser
-- acknowledgement. Historical v5-v7 evidence and v8 field batches stay intact.
CREATE TABLE rockdev.offline_sync_batches_v9 (
  batch_id uuid PRIMARY KEY,
  actor_user_id uuid NOT NULL,
  device_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND octet_length(payload::text) <= 2097152),
  created_at timestamptz NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX offline_sync_batches_v9_actor_idx ON rockdev.offline_sync_batches_v9
  (actor_user_id, accepted_at DESC);

CREATE TABLE rockdev.offline_sync_operation_receipts_v9 (
  batch_id uuid NOT NULL REFERENCES rockdev.offline_sync_batches_v9(batch_id) ON DELETE RESTRICT,
  operation_id uuid NOT NULL,
  ordinal integer NOT NULL CHECK (ordinal >= 0 AND ordinal < 100),
  status text NOT NULL CHECK (status IN ('APPLIED','DEFERRED','STALE','REVOKED','REJECTED')),
  receipt jsonb NOT NULL CHECK (jsonb_typeof(receipt) = 'object' AND octet_length(receipt::text) <= 16384),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (batch_id, operation_id),
  UNIQUE (batch_id, ordinal)
);

CREATE TABLE rockdev.offline_sync_commits_v9 (
  batch_id uuid PRIMARY KEY REFERENCES rockdev.offline_sync_batches_v9(batch_id) ON DELETE RESTRICT,
  stage text NOT NULL CHECK (stage IN ('COMMITTED','NEEDS_REVIEW','RETRY_PENDING')),
  receipt jsonb NOT NULL CHECK (jsonb_typeof(receipt) = 'object' AND octet_length(receipt::text) <= 524288),
  committed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

REVOKE ALL ON rockdev.offline_sync_batches_v9,rockdev.offline_sync_operation_receipts_v9,
  rockdev.offline_sync_commits_v9 FROM PUBLIC;
DO $grants$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT ON rockdev.offline_sync_batches_v9,
      rockdev.offline_sync_operation_receipts_v9,rockdev.offline_sync_commits_v9 TO rockdev_api;
  END IF;
END $grants$;

CREATE TRIGGER offline_sync_batches_v9_immutable BEFORE UPDATE OR DELETE
  ON rockdev.offline_sync_batches_v9 FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER offline_sync_operation_receipts_v9_immutable BEFORE UPDATE OR DELETE
  ON rockdev.offline_sync_operation_receipts_v9 FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER offline_sync_commits_v9_immutable BEFORE UPDATE OR DELETE
  ON rockdev.offline_sync_commits_v9 FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
