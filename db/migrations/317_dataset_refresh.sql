-- The existing ICNF, land and DGT schedulers remain authoritative for their
-- sources. Only previously unscheduled providers are registered here.
CREATE TABLE rockdev.dataset_refresh_schedules (
  key text PRIMARY KEY CHECK(key ~ '^[a-z][a-z0-9.-]{0,119}$'),
  title text NOT NULL,interval_days integer NOT NULL CHECK(interval_days BETWEEN 1 AND 3650),
  enabled boolean NOT NULL DEFAULT true,next_check_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_checked_at timestamptz,source_published_at text,observed_fingerprint text,
  state text NOT NULL DEFAULT 'DUE' CHECK(state IN ('CURRENT','DUE','CHECKING','QUEUED','BUILDING','READY','PUBLISHING','DEFERRED','FAILED')),
  failure text,deferred_reason text,claim_token uuid,claim_until timestamptz,
  requested_generation bigint NOT NULL DEFAULT 0,claimed_generation bigint,
  active_version_id uuid,last_imported_at timestamptz
);
CREATE TABLE rockdev.dataset_refresh_checks (
  id uuid PRIMARY KEY,key text NOT NULL REFERENCES rockdev.dataset_refresh_schedules(key),
  checked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  outcome text NOT NULL CHECK(outcome IN ('CHANGED','UNCHANGED','FAILED','DEFERRED')),
  fingerprint text CHECK(fingerprint ~ '^[a-f0-9]{64}$'),source_published_at text,
  evidence jsonb NOT NULL,failure text
);
CREATE INDEX dataset_refresh_checks_latest ON rockdev.dataset_refresh_checks(key,checked_at DESC);
CREATE TABLE rockdev.dataset_refresh_versions (
  id uuid PRIMARY KEY,key text NOT NULL REFERENCES rockdev.dataset_refresh_schedules(key),
  check_id uuid NOT NULL REFERENCES rockdev.dataset_refresh_checks(id),fingerprint text NOT NULL CHECK(fingerprint ~ '^[a-f0-9]{64}$'),
  source_published_at text,evidence jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(key,fingerprint)
);
ALTER TABLE rockdev.dataset_refresh_schedules ADD FOREIGN KEY(active_version_id) REFERENCES rockdev.dataset_refresh_versions(id);
CREATE TABLE rockdev.dataset_refresh_jobs (
  version_id uuid PRIMARY KEY REFERENCES rockdev.dataset_refresh_versions(id),
  state text NOT NULL DEFAULT 'QUEUED' CHECK(state IN ('QUEUED','BUILDING','READY','PUBLISHING','PUBLISHED','DEFERRED','FAILED','SUPERSEDED')),
  stage text NOT NULL DEFAULT 'acquire',checkpoint jsonb NOT NULL DEFAULT '{}',
  retry_at timestamptz NOT NULL DEFAULT clock_timestamp(),claim_token uuid,claim_until timestamptz,
  attempt integer NOT NULL DEFAULT 0,failure text,deferred_reason text,updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX dataset_refresh_jobs_due ON rockdev.dataset_refresh_jobs(retry_at) WHERE state NOT IN ('PUBLISHED','SUPERSEDED');
CREATE TABLE rockdev.dataset_refresh_publications (
  id uuid PRIMARY KEY,version_id uuid NOT NULL REFERENCES rockdev.dataset_refresh_versions(id),
  published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  action text NOT NULL CHECK(action IN ('PUBLISH','ROLLBACK')),previous_version_id uuid REFERENCES rockdev.dataset_refresh_versions(id),
  receipt jsonb NOT NULL
);
CREATE TABLE rockdev.dataset_refresh_requests (
  id uuid PRIMARY KEY,key text NOT NULL,actor_user_id uuid NOT NULL,requested_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.dataset_refresh_dgt_scopes (
  version_id uuid NOT NULL REFERENCES rockdev.dataset_refresh_versions(id),
  original_preview_id uuid NOT NULL REFERENCES rockdev.dgt_acquisition_previews(id),
  preview_id uuid NOT NULL REFERENCES rockdev.dgt_acquisition_previews(id),
  job_id uuid REFERENCES rockdev.dgt_acquisition_jobs(id),
  source_manifest_sha256 text,
  completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(version_id,original_preview_id)
);
INSERT INTO rockdev.dataset_refresh_schedules(key,title,interval_days) VALUES
  ('osm-portugal','OpenStreetMap · Portugal',7),('protomaps','Protomaps background',7),
  ('routes-icnf','Official routes · ICNF',7),('routes-mirandela','Official routes · Mirandela',7),
  ('routes-cantanhede','Official routes · Cantanhede',7),('orthophotos','DGT orthophotos',30),
  ('lidar','DGT LiDAR and terrain',30),('geology','LNEG geology',90);
-- A stable dataset identity is independent of the historical storage key and
-- the edition in an immutable release. Old keys/receipts remain readable.
ALTER TABLE rockdev.land_data_sources ADD COLUMN dataset_key text;
UPDATE rockdev.land_data_sources SET dataset_key=CASE key WHEN 'cos2025' THEN 'cos' WHEN 'ifap-baldios2025' THEN 'ifap-baldios' ELSE key END;
ALTER TABLE rockdev.land_data_sources ADD COLUMN last_checked_at timestamptz;
ALTER TABLE rockdev.land_data_sources ADD COLUMN source_descriptor jsonb;
ALTER TABLE rockdev.land_data_sources ADD COLUMN source_fingerprint text;
ALTER TABLE rockdev.land_data_sources ADD COLUMN refresh_deferred_reason text;
ALTER TABLE rockdev.land_data_sources ADD COLUMN refresh_deferred_until timestamptz;
CREATE TABLE rockdev.land_data_checks (
  id uuid PRIMARY KEY,source_key text NOT NULL REFERENCES rockdev.land_data_sources(key),
  checked_at timestamptz NOT NULL DEFAULT clock_timestamp(),outcome text NOT NULL CHECK(outcome IN ('CHANGED','UNCHANGED','FAILED')),
  descriptor jsonb,fingerprint text,failure text
);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['dataset_refresh_checks','dataset_refresh_versions','dataset_refresh_publications','dataset_refresh_requests','dataset_refresh_dgt_scopes','land_data_checks'] LOOP
    EXECUTE format('CREATE TRIGGER immutable_record BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record()',t);
    EXECUTE format('CREATE TRIGGER immutable_truncate BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record()',t);
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT ON rockdev.dataset_refresh_schedules,rockdev.dataset_refresh_checks,rockdev.dataset_refresh_versions,rockdev.dataset_refresh_jobs,rockdev.dataset_refresh_publications,rockdev.land_data_checks TO rockdev_api;
    GRANT UPDATE(next_check_at,requested_generation,state,failure,deferred_reason) ON rockdev.dataset_refresh_schedules TO rockdev_api;
    GRANT SELECT,INSERT ON rockdev.dataset_refresh_requests TO rockdev_api;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_operator') THEN
    GRANT SELECT,UPDATE ON rockdev.dataset_refresh_schedules TO rockdev_operator;
    GRANT SELECT,INSERT,UPDATE ON rockdev.dataset_refresh_jobs TO rockdev_operator;
    GRANT SELECT,INSERT ON rockdev.dataset_refresh_checks,rockdev.dataset_refresh_versions,rockdev.dataset_refresh_publications,rockdev.land_data_checks TO rockdev_operator;
  END IF;
END $$;
