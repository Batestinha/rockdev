-- Retire old creation/publication paths. Historical rows remain immutable and readable
-- by the retention worker; only FAILED/EXPIRED/PURGED status and deletion evidence remain writable.
SELECT pg_advisory_xact_lock(hashtextextended('rockdev:map-pack-store',0));
ALTER TABLE rockdev.map_pack_requests ADD CONSTRAINT map_pack_requests_retired CHECK(false) NOT VALID;
ALTER TABLE rockdev.map_pack_outbox_work ADD CONSTRAINT map_pack_outbox_work_retired CHECK(false) NOT VALID;
ALTER TABLE rockdev.map_pack_publication_intents ADD CONSTRAINT map_pack_publication_intents_retired CHECK(false) NOT VALID;
ALTER TABLE rockdev.map_pack_requests_v2 ADD CONSTRAINT map_pack_requests_v2_retired CHECK(false) NOT VALID;
ALTER TABLE rockdev.map_pack_outbox_work_v2 ADD CONSTRAINT map_pack_outbox_work_v2_retired CHECK(false) NOT VALID;
ALTER TABLE rockdev.map_pack_bundle_manifests_v2 ADD CONSTRAINT map_pack_bundle_manifests_v2_retired CHECK(false) NOT VALID;
ALTER TABLE rockdev.map_pack_publication_intents_v2 ADD CONSTRAINT map_pack_publication_intents_v2_retired CHECK(false) NOT VALID;
ALTER TABLE rockdev.map_pack_status_events ADD CONSTRAINT map_pack_status_events_retention_only
  CHECK(state IN ('FAILED','EXPIRED','PURGED')) NOT VALID;
ALTER TABLE rockdev.map_pack_status_events_v2 ADD CONSTRAINT map_pack_status_events_v2_retention_only
  CHECK(state IN ('FAILED','EXPIRED','PURGED')) NOT VALID;

INSERT INTO rockdev.map_pack_status_events(pack_id,state,failure_code,detail)
SELECT request.id,'FAILED','retired_portable_contract','{"retiredByMigration":"092_retire_old_portable_requests","currentContract":"topomare.rockdev.map-pack.v4"}'::jsonb
FROM rockdev.map_pack_requests request JOIN LATERAL (
  SELECT state FROM rockdev.map_pack_status_events WHERE pack_id=request.id ORDER BY id DESC LIMIT 1
) latest ON true WHERE latest.state IN ('QUEUED','BUILDING');
INSERT INTO rockdev.map_pack_status_events_v2(pack_id,state,failure_code,detail)
SELECT request.id,'FAILED','retired_portable_contract','{"retiredByMigration":"092_retire_old_portable_requests","currentContract":"topomare.rockdev.map-pack.v4"}'::jsonb
FROM rockdev.map_pack_requests_v2 request JOIN LATERAL (
  SELECT state FROM rockdev.map_pack_status_events_v2 WHERE pack_id=request.id ORDER BY id DESC LIMIT 1
) latest ON true WHERE latest.state IN ('QUEUED','BUILDING');

DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    REVOKE INSERT ON rockdev.map_pack_requests,rockdev.map_pack_outbox_work,
      rockdev.map_pack_requests_v2,rockdev.map_pack_outbox_work_v2 FROM rockdev_api;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_map_pack_worker') THEN
    REVOKE INSERT ON rockdev.map_pack_publication_intents,rockdev.map_pack_publication_intents_v2,
      rockdev.map_pack_bundle_manifests_v2 FROM rockdev_map_pack_worker;
  END IF;
END $$;
