-- Keep existing releases immutable and their v1 contracts unchanged.
ALTER TABLE rockdev.land_data_sources DROP CONSTRAINT land_data_sources_key_check;
ALTER TABLE rockdev.land_data_sources ADD CONSTRAINT land_data_sources_key_check
  CHECK(key IN ('cos2025','ifap-baldios2025','dgt-cadastro'));
ALTER TABLE rockdev.land_data_releases DROP CONSTRAINT land_data_releases_source_key_check;
ALTER TABLE rockdev.land_data_releases ADD CONSTRAINT land_data_releases_source_key_check
  CHECK(source_key IN ('cos2025','ifap-baldios2025','dgt-cadastro'));
-- A single worker admission lock serializes expensive land acquisitions. The
-- lease token is still required to renew or publish a particular source.
ALTER TABLE rockdev.land_data_sources ADD COLUMN attempt_started_at timestamptz;
ALTER TABLE rockdev.land_data_sources ADD COLUMN reserved_bytes bigint NOT NULL DEFAULT 0 CHECK(reserved_bytes>=0);
