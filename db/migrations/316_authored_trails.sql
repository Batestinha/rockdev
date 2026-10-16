-- Authored trails are independent of Sector approaches and upstream networks.
CREATE TABLE rockdev.authored_trails(
  id uuid PRIMARY KEY,
  revision bigint NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991),
  geometry geometry(LineString,4326) NOT NULL CHECK(ST_NPoints(geometry) BETWEEN 2 AND 16384 AND NOT ST_IsEmpty(geometry)),
  payload jsonb NOT NULL CHECK(payload->>'trailId'=id::text AND (payload->>'revision')::bigint=revision
    AND octet_length(convert_to(payload::text,'UTF8'))<=2097152),
  retired_at timestamptz
);
CREATE INDEX authored_trails_geometry_idx ON rockdev.authored_trails USING gist(geometry) WHERE retired_at IS NULL;
CREATE TABLE rockdev.authored_trail_revisions(
  trail_id uuid NOT NULL REFERENCES rockdev.authored_trails(id) ON DELETE RESTRICT,
  revision bigint NOT NULL,
  actor_user_id uuid NOT NULL,
  mutation_id uuid NOT NULL,
  payload jsonb NOT NULL,
  payload_sha256 text NOT NULL CHECK(payload_sha256=rockdev.canonical_json_sha256(payload)),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(trail_id,revision)
);
CREATE TABLE rockdev.authored_trail_mutations(
  actor_user_id uuid NOT NULL,
  mutation_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK(request_sha256=rockdev.canonical_json_sha256(request_payload)),
  request_payload jsonb NOT NULL,
  response_payload jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(actor_user_id,mutation_id)
);
CREATE FUNCTION rockdev.protect_authored_trail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'trails use retained retirement records'; END IF;
  IF OLD.retired_at IS NOT NULL OR NEW.id<>OLD.id OR NEW.revision<>OLD.revision+1
    OR NEW.payload->>'createdBy' IS DISTINCT FROM OLD.payload->>'createdBy'
    OR NEW.payload->>'createdAt' IS DISTINCT FROM OLD.payload->>'createdAt'
    THEN RAISE EXCEPTION 'trail identity, retirement and revision are protected'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER authored_trail_current_revision BEFORE UPDATE OR DELETE ON rockdev.authored_trails
  FOR EACH ROW EXECUTE FUNCTION rockdev.protect_authored_trail();
CREATE TRIGGER authored_trail_no_truncate BEFORE TRUNCATE ON rockdev.authored_trails
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();
DO $$ DECLARE item text; BEGIN
  FOREACH item IN ARRAY ARRAY['authored_trail_revisions','authored_trail_mutations'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change()',item||'_immutable',item);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change()',item||'_no_truncate',item);
  END LOOP;
END $$;
REVOKE ALL ON rockdev.authored_trails,rockdev.authored_trail_revisions,rockdev.authored_trail_mutations FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE ON rockdev.authored_trails TO rockdev_api;
GRANT SELECT,INSERT ON rockdev.authored_trail_revisions,rockdev.authored_trail_mutations TO rockdev_api;
ALTER TABLE rockdev.offline_sync_batches_v9 DROP CONSTRAINT offline_sync_batch_version,
  ADD CONSTRAINT offline_sync_batch_version CHECK(schema_version IN(9,10,11,12)
    AND payload->>'schemaVersion'=schema_version::text
    AND payload->>'contract'='topomare.rockdev.offline-sync.v'||schema_version::text);

-- Full freehand geometry and conflict evidence must fit their durable receipts.
-- Preserve the established bounds for the older protocols.
ALTER TABLE rockdev.offline_sync_operation_receipts_v9 DROP CONSTRAINT offline_sync_operation_receipts_v9_receipt_check,
  ADD CONSTRAINT offline_sync_operation_receipts_v9_receipt_check CHECK(jsonb_typeof(receipt)='object' AND
    octet_length(receipt::text)<=CASE WHEN receipt ? 'trailMutation' OR receipt->'draftValue'->>'kind' IN
      ('TRAIL_CREATE','TRAIL_UPDATE','TRAIL_RETIRE') THEN 8388608 ELSE 16384 END);
ALTER TABLE rockdev.offline_sync_commits_v9 DROP CONSTRAINT offline_sync_commits_v9_receipt_check,
  ADD CONSTRAINT offline_sync_commits_v9_receipt_check CHECK(jsonb_typeof(receipt)='object' AND
    octet_length(receipt::text)<=CASE WHEN receipt->>'schemaVersion'='12' THEN 16777216 ELSE 524288 END);
