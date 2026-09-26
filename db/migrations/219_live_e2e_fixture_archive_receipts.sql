-- Retain an immutable receipt when an operator archives a completed live E2E
-- fixture whose protected media and drawing evidence must remain available.
-- Archived v2 Boulders stay visible through the archived Browse path. The
-- earlier lifecycle check permitted only unarchived records, so admit the
-- terminal BUSTED state while preserving the four active stage values.
ALTER TABLE rockdev.boulders DROP CONSTRAINT current_boulder_lifecycle;
ALTER TABLE rockdev.boulders ADD CONSTRAINT current_boulder_lifecycle
  CHECK (place_epoch <> 2 OR tombstoned_at IS NOT NULL OR
    (standalone_lifecycle::text IN
      ('POTENTIAL_UNVISITED','BUSTED','DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED')
      AND (archived_at IS NULL OR standalone_lifecycle::text = 'BUSTED')));

CREATE TABLE rockdev.live_e2e_fixture_archives (
  id uuid PRIMARY KEY,
  cohort_id uuid NOT NULL,
  place_id uuid NOT NULL UNIQUE REFERENCES rockdev.boulders(id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL,
  previous_aggregate_revision bigint NOT NULL CHECK (previous_aggregate_revision > 0),
  archived_aggregate_revision bigint NOT NULL CHECK (archived_aggregate_revision = previous_aggregate_revision + 1),
  receipt jsonb NOT NULL CHECK (jsonb_typeof(receipt) = 'object' AND octet_length(receipt::text) <= 16384),
  receipt_sha256 text NOT NULL CHECK (receipt_sha256 ~ '^[a-f0-9]{64}$'
    AND receipt_sha256 = rockdev.canonical_json_sha256(receipt)),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((receipt->>'contract' = 'topomare.rockdev.live-e2e-fixture-archive.v1'
    AND receipt->>'cohortId' = cohort_id::text
    AND receipt->>'placeId' = place_id::text
    AND receipt->>'actorUserId' = actor_user_id::text) IS TRUE)
);

CREATE INDEX rockdev_live_e2e_fixture_archives_cohort_idx
  ON rockdev.live_e2e_fixture_archives(cohort_id, recorded_at);

CREATE TRIGGER rockdev_live_e2e_fixture_archives_immutable
BEFORE UPDATE OR DELETE ON rockdev.live_e2e_fixture_archives
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE TRIGGER rockdev_live_e2e_fixture_archives_no_truncate
BEFORE TRUNCATE ON rockdev.live_e2e_fixture_archives
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();
