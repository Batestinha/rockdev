-- A file publication is sufficient native input provenance. A complete-area
-- acquisition receipt remains a separate immutable aggregate, never fabricated.
ALTER TABLE rockdev.national_raw_cache DROP CONSTRAINT national_raw_cache_acquisition_job_id_fkey;
ALTER TABLE rockdev.national_raw_cache ADD CONSTRAINT national_raw_cache_acquisition_job_id_fkey
 FOREIGN KEY(acquisition_job_id) REFERENCES rockdev.dgt_acquisition_jobs(id);
CREATE TABLE rockdev.dgt_raw_publications(
 job_id uuid NOT NULL REFERENCES rockdev.dgt_acquisition_jobs(id),item_ordinal integer NOT NULL,
 publication_intent_id uuid NOT NULL REFERENCES rockdev.dgt_acquisition_publication_intents(id),
 sha256 text NOT NULL CHECK(sha256~'^[a-f0-9]{64}$'),byte_size bigint NOT NULL CHECK(byte_size>0),
 native jsonb NOT NULL,receipt_sha256 text NOT NULL CHECK(receipt_sha256~'^[a-f0-9]{64}$'),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(job_id,item_ordinal));
CREATE INDEX dgt_raw_publication_content ON rockdev.dgt_raw_publications(sha256);
CREATE TABLE rockdev.dgt_raw_verifications(
 receipt_sha256 text PRIMARY KEY CHECK(receipt_sha256~'^[a-f0-9]{64}$'),
 sha256 text NOT NULL REFERENCES rockdev.national_raw_cache(sha256),record jsonb NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE INDEX dgt_raw_verification_content ON rockdev.dgt_raw_verifications(sha256,recorded_at DESC);
CREATE TABLE rockdev.dgt_pipeline_claims(
 claim_id uuid PRIMARY KEY REFERENCES rockdev.dgt_acquisition_claims(id),
 protocol text NOT NULL CHECK(protocol='incremental-files-v1'),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE TABLE rockdev.discovery_incremental_sources(
 manifest_sha256 text NOT NULL REFERENCES rockdev.discovery_sources(manifest_sha256),
 plan_id uuid NOT NULL REFERENCES rockdev.national_acquisition_plans(id),
 cell_x integer NOT NULL,cell_y integer NOT NULL,
 inventory_proof jsonb NOT NULL,proof_sha256 text NOT NULL CHECK(proof_sha256~'^[a-f0-9]{64}$'),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(manifest_sha256,plan_id,cell_x,cell_y));
CREATE INDEX discovery_incremental_cell ON rockdev.discovery_incremental_sources(plan_id,cell_x,cell_y);
CREATE TABLE rockdev.discovery_pipeline_revisions(
 receipt_sha256 text PRIMARY KEY CHECK(receipt_sha256~'^[a-f0-9]{64}$'),
 scanner_revision text NOT NULL,image_digest text NOT NULL CHECK(image_digest~'^sha256:[a-f0-9]{64}$'),
 implementation_sha256 text NOT NULL CHECK(implementation_sha256~'^[a-f0-9]{64}$'),
 evidence jsonb NOT NULL,recorded_at timestamptz NOT NULL DEFAULT clock_timestamp());
DO $$ DECLARE name text; BEGIN
 FOREACH name IN ARRAY ARRAY['dgt_raw_publications','dgt_raw_verifications','dgt_pipeline_claims','discovery_incremental_sources','discovery_pipeline_revisions'] LOOP
  EXECUTE format('CREATE TRIGGER immutable_record BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record()',name);
  EXECUTE format('CREATE TRIGGER no_truncate BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record()',name);
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
   EXECUTE format('GRANT SELECT,INSERT ON rockdev.%I TO rockdev_api',name);
  END IF;
 END LOOP;
END $$;

-- Renewable cache leases, separate from immutable scientific evidence.
CREATE TABLE rockdev.dgt_frontier_pins(sha256 text PRIMARY KEY REFERENCES rockdev.national_raw_cache(sha256),expires_at timestamptz NOT NULL);
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
 GRANT SELECT,INSERT,UPDATE,DELETE ON rockdev.dgt_frontier_pins TO rockdev_api;
END IF;END $$;
