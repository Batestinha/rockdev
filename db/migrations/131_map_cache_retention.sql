ALTER TABLE rockdev.discovery_storage_retention_events DROP CONSTRAINT discovery_storage_retention_events_scope_check;
ALTER TABLE rockdev.discovery_storage_retention_events ADD CONSTRAINT discovery_storage_retention_events_scope_check
  CHECK(scope IN ('DISCOVERY_SCRATCH','RETIRED_MAP_ARCHIVE','RETIRED_MAP_CACHE'));
