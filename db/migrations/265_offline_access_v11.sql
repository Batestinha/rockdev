-- Admit the entry-free access operation envelope while retaining every
-- historical v9/v10 offline batch and receipt byte-for-byte.
ALTER TABLE rockdev.offline_sync_batches_v9
  DROP CONSTRAINT offline_sync_batch_version,
  ADD CONSTRAINT offline_sync_batch_version CHECK(schema_version IN(9,10,11)
    AND payload->>'schemaVersion'=schema_version::text
    AND payload->>'contract'='topomare.rockdev.offline-sync.v'||schema_version::text);
