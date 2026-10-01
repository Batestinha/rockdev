-- Registration defaults to keeping the editor gate closed. An explicit
-- activation retains its reviewed compatibility receipt in the operation.
-- Old pinned releases and references remain append-only.
CREATE TABLE rockdev.approach_network_registration_operations(
  id uuid PRIMARY KEY,
  release_id text NOT NULL REFERENCES rockdev.approach_network_releases(release_id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL,
  source_commit text NOT NULL CHECK(source_commit ~ '^[a-f0-9]{40}$'),
  source_tree text NOT NULL CHECK(source_tree ~ '^[a-f0-9]{40}$'),
  operation jsonb NOT NULL CHECK(jsonb_typeof(operation)='object'),
  operation_sha256 text NOT NULL CHECK(operation_sha256=rockdev.canonical_json_sha256(operation)),
  result jsonb NOT NULL CHECK(jsonb_typeof(result)='object'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER approach_network_registration_immutable BEFORE UPDATE OR DELETE
  ON rockdev.approach_network_registration_operations FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER approach_network_registration_no_truncate BEFORE TRUNCATE
  ON rockdev.approach_network_registration_operations FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();
REVOKE ALL ON rockdev.approach_network_registration_operations FROM PUBLIC;
GRANT SELECT ON rockdev.approach_network_registration_operations TO rockdev_api;
