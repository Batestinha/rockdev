-- National source/catalog and processing identities do not reference places.
CREATE TABLE rockdev.national_source_releases (
  source_id text NOT NULL,
  source_version text NOT NULL,
  manifest_sha256 text NOT NULL CHECK (manifest_sha256 ~ '^[a-f0-9]{64}$'),
  manifest jsonb NOT NULL CHECK (jsonb_typeof(manifest)='object'),
  published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(source_id,source_version)
);
CREATE TABLE rockdev.national_provider_health (
  source_id text PRIMARY KEY,
  source_version text NOT NULL,
  last_success_at timestamptz,
  last_failure_at timestamptz,
  failure_code text,
  retry_after timestamptz,
  consecutive_failures integer NOT NULL DEFAULT 0 CHECK(consecutive_failures>=0)
);
-- This is an evictable delivery cache, never an evidence or source archive.
CREATE TABLE rockdev.national_tile_cache (
  cache_key text PRIMARY KEY CHECK(cache_key ~ '^[a-f0-9]{64}$'),
  byte_size bigint NOT NULL CHECK(byte_size>0),
  last_used_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  pinned_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX national_tile_cache_lru ON rockdev.national_tile_cache(last_used_at) WHERE pinned_until IS NULL;
CREATE TABLE rockdev.national_processing_control (
  territory text PRIMARY KEY CHECK(territory IN ('MAINLAND','MADEIRA','AZORES')),
  paused boolean NOT NULL DEFAULT true,
  priority integer NOT NULL DEFAULT 0 CHECK(priority BETWEEN 0 AND 100),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_by uuid
);
INSERT INTO rockdev.national_processing_control(territory) VALUES('MAINLAND'),('MADEIRA'),('AZORES');
CREATE TABLE rockdev.national_processing_control_events (
  id uuid PRIMARY KEY,
  territory text NOT NULL REFERENCES rockdev.national_processing_control(territory),
  actor_user_id uuid NOT NULL,
  paused boolean NOT NULL,
  priority integer NOT NULL CHECK(priority BETWEEN 0 AND 100),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE FUNCTION rockdev.national_immutable_record() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN RAISE EXCEPTION 'national provenance records are immutable'; END $$;
REVOKE ALL ON FUNCTION rockdev.national_immutable_record() FROM PUBLIC;
CREATE TRIGGER national_source_release_immutable BEFORE UPDATE OR DELETE ON rockdev.national_source_releases
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER national_control_event_immutable BEFORE UPDATE OR DELETE ON rockdev.national_processing_control_events
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT ON rockdev.national_source_releases,rockdev.national_processing_control_events TO rockdev_api;
    GRANT SELECT,INSERT,UPDATE ON rockdev.national_provider_health,rockdev.national_processing_control TO rockdev_api;
    GRANT SELECT,INSERT,UPDATE,DELETE ON rockdev.national_tile_cache TO rockdev_api;
  END IF;
END $$;
