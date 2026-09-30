-- Keep issued v9 payloads, identity guards, native recordings and receipts
-- intact. The same append-only journal registry admits the coordinated v10
-- format with an explicit version; each HTTP reader uses its strict contract.
ALTER TABLE rockdev.offline_sync_batches_v9 ADD COLUMN schema_version integer NOT NULL DEFAULT 9;
ALTER TABLE rockdev.offline_sync_batches_v9 ADD CONSTRAINT offline_sync_batch_version
  CHECK(schema_version IN(9,10) AND payload->>'schemaVersion'=schema_version::text AND
    payload->>'contract'='topomare.rockdev.offline-sync.v'||schema_version::text);
CREATE INDEX offline_sync_batches_version_actor ON rockdev.offline_sync_batches_v9(schema_version,actor_user_id,accepted_at DESC);
CREATE TRIGGER offline_sync_batches_no_truncate BEFORE TRUNCATE ON rockdev.offline_sync_batches_v9
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER offline_sync_receipts_no_truncate BEFORE TRUNCATE ON rockdev.offline_sync_operation_receipts_v9
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER offline_sync_commits_no_truncate BEFORE TRUNCATE ON rockdev.offline_sync_commits_v9
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();

-- These references keep network releases attributable to their original
-- pending or committed journals, independent of subsequent map updates.
CREATE TABLE rockdev.offline_approach_network_references (
  batch_id uuid NOT NULL REFERENCES rockdev.offline_sync_batches_v9(batch_id) ON DELETE RESTRICT,
  release_id text NOT NULL REFERENCES rockdev.approach_network_releases(release_id) ON DELETE RESTRICT,
  manifest_sha256 text NOT NULL CHECK(manifest_sha256 ~ '^[a-f0-9]{64}$'),
  PRIMARY KEY(batch_id,release_id)
);
CREATE FUNCTION rockdev.guard_offline_approach_network_reference() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $guard$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM rockdev.approach_network_releases release
    WHERE release.release_id=NEW.release_id AND release.manifest_sha256=NEW.manifest_sha256) THEN
    RAISE EXCEPTION 'An offline Follow section must bind its immutable network manifest';
  END IF;
  RETURN NEW;
END $guard$;
CREATE TRIGGER offline_approach_network_references_binding BEFORE INSERT ON rockdev.offline_approach_network_references
  FOR EACH ROW EXECUTE FUNCTION rockdev.guard_offline_approach_network_reference();
CREATE TRIGGER offline_approach_network_references_immutable BEFORE UPDATE OR DELETE
  ON rockdev.offline_approach_network_references FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER offline_approach_network_references_no_truncate BEFORE TRUNCATE
  ON rockdev.offline_approach_network_references FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();
REVOKE ALL ON rockdev.offline_approach_network_references FROM PUBLIC;
REVOKE ALL ON FUNCTION rockdev.guard_offline_approach_network_reference() FROM PUBLIC;
DO $grants$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT ON rockdev.offline_approach_network_references TO rockdev_api;
  END IF;
END $grants$;
