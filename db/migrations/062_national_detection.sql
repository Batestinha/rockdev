-- Detector geography and provenance are independent of optional place groupings.
ALTER TABLE rockdev.national_processing_control ADD COLUMN last_claim_at timestamptz NOT NULL DEFAULT 'epoch';
CREATE TABLE rockdev.national_detector_profiles (
  id uuid PRIMARY KEY, source_manifest_sha256 text NOT NULL,
  profile jsonb NOT NULL, profile_sha256 text NOT NULL UNIQUE,
  geography public.geometry(Polygon,4326) NOT NULL,
  created_by uuid, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.national_detector_jobs (
  id uuid PRIMARY KEY, job_key text NOT NULL UNIQUE CHECK(job_key ~ '^[a-f0-9]{64}$'),
  source_id text NOT NULL, source_version text NOT NULL,
  profile_id uuid NOT NULL REFERENCES rockdev.national_detector_profiles(id),
  territory text NOT NULL REFERENCES rockdev.national_processing_control(territory),
  crs integer NOT NULL CHECK(crs IN (3763,5014,5015,5016)), cell_x integer NOT NULL, cell_y integer NOT NULL,
  halo_metres integer NOT NULL CHECK(halo_metres BETWEEN 256 AND 2048),
  stage text NOT NULL DEFAULT 'ACQUIRE' CHECK(stage IN ('ACQUIRE','PREPARE','SCAN','PUBLISH','COMPLETED')),
  lease_id uuid, lease_until timestamptz, attempts integer NOT NULL DEFAULT 0,
  retry_after timestamptz NOT NULL DEFAULT 'epoch', failure_code text,
  queued_at timestamptz NOT NULL DEFAULT clock_timestamp(), completed_at timestamptz,
  FOREIGN KEY(source_id,source_version) REFERENCES rockdev.national_source_releases(source_id,source_version),
  CHECK((lease_id IS NULL) = (lease_until IS NULL))
);
CREATE INDEX national_detector_jobs_queue ON rockdev.national_detector_jobs(territory,retry_after,queued_at) WHERE stage<>'COMPLETED';
CREATE FUNCTION rockdev.national_job_identity_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF (to_jsonb(NEW)-ARRAY['stage','lease_id','lease_until','attempts','retry_after','failure_code','completed_at'])
    IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['stage','lease_id','lease_until','attempts','retry_after','failure_code','completed_at']) THEN
    RAISE EXCEPTION 'national job source, geography and algorithm identities are immutable';
  END IF;
  IF OLD.stage='COMPLETED' AND NEW IS DISTINCT FROM OLD THEN RAISE EXCEPTION 'completed national work is immutable'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.national_job_identity_guard() FROM PUBLIC;
CREATE TRIGGER national_job_identity_guard BEFORE UPDATE ON rockdev.national_detector_jobs
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_job_identity_guard();
CREATE TABLE rockdev.national_detector_receipts (
  job_id uuid NOT NULL REFERENCES rockdev.national_detector_jobs(id),
  stage text NOT NULL CHECK(stage IN ('ACQUIRE','PREPARE','SCAN','PUBLISH')),
  receipt_sha256 text NOT NULL CHECK(receipt_sha256 ~ '^[a-f0-9]{64}$'), receipt jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(job_id,stage)
);
CREATE TABLE rockdev.national_detector_runs (
  job_id uuid PRIMARY KEY REFERENCES rockdev.national_detector_jobs(id),
  run_sha256 text NOT NULL CHECK(run_sha256 ~ '^[a-f0-9]{64}$'),
  generated_at timestamptz NOT NULL, candidate_count integer NOT NULL CHECK(candidate_count BETWEEN 0 AND 10000)
);
CREATE TABLE rockdev.national_detector_candidates (
  id uuid PRIMARY KEY, job_id uuid NOT NULL REFERENCES rockdev.national_detector_runs(job_id),
  stable_grid_key text NOT NULL, evidence jsonb NOT NULL,
  location public.geometry(Point,4326) NOT NULL,
  feature_sha256 text NOT NULL CHECK(feature_sha256 ~ '^[a-f0-9]{64}$'),
  spatial_block text NOT NULL, UNIQUE(job_id,stable_grid_key)
);
CREATE INDEX national_detector_candidates_location ON rockdev.national_detector_candidates USING gist(location);
CREATE TABLE rockdev.national_detector_reviews (
  id uuid PRIMARY KEY, candidate_id uuid NOT NULL REFERENCES rockdev.national_detector_candidates(id),
  actor_user_id uuid NOT NULL, label text NOT NULL CHECK(label IN ('POSITIVE','NEGATIVE','UNSURE')),
  evidence_photo_id uuid REFERENCES rockdev.detector_evidence_photos(id),
  request_sha256 text NOT NULL, request jsonb NOT NULL,
  reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp(), UNIQUE(candidate_id,actor_user_id),
  CHECK((label='UNSURE' AND evidence_photo_id IS NULL) OR (label<>'UNSURE' AND evidence_photo_id IS NOT NULL))
);
CREATE UNIQUE INDEX national_detector_first_decisive_review ON rockdev.national_detector_reviews(candidate_id) WHERE label<>'UNSURE';
CREATE TABLE rockdev.national_detector_training_snapshots (
  id uuid PRIMARY KEY, source_manifest_sha256 text NOT NULL, profile_sha256 text NOT NULL,
  algorithm_sha256 text NOT NULL, snapshot_sha256 text NOT NULL UNIQUE,
  snapshot jsonb NOT NULL, created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE rockdev.detector_evidence_upload_intents
  DROP CONSTRAINT rockdev_detector_evidence_one_candidate_epoch,
  ADD COLUMN national_candidate_id uuid REFERENCES rockdev.national_detector_candidates(id),
  ADD CONSTRAINT rockdev_detector_evidence_one_candidate_epoch
    CHECK(num_nonnulls(candidate_id,candidate_v4_id,national_candidate_id)=1);
ALTER TABLE rockdev.detector_evidence_photos
  DROP CONSTRAINT rockdev_detector_evidence_photo_one_candidate_epoch,
  ADD COLUMN national_candidate_id uuid REFERENCES rockdev.national_detector_candidates(id),
  ADD CONSTRAINT rockdev_detector_evidence_photo_one_candidate_epoch
    CHECK(num_nonnulls(candidate_id,candidate_v4_id,national_candidate_id)=1);
CREATE INDEX national_evidence_upload_candidate ON rockdev.detector_evidence_upload_intents(national_candidate_id) WHERE national_candidate_id IS NOT NULL;
CREATE INDEX national_evidence_photo_candidate ON rockdev.detector_evidence_photos(national_candidate_id) WHERE national_candidate_id IS NOT NULL;
CREATE FUNCTION rockdev.national_evidence_binding_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.national_candidate_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM rockdev.detector_evidence_upload_intents i WHERE i.id=NEW.upload_intent_id
      AND i.national_candidate_id=NEW.national_candidate_id AND i.actor_user_id=NEW.uploader_user_id
      AND i.captured_at=NEW.captured_at
  ) THEN RAISE EXCEPTION 'national field evidence must match its immutable upload intent'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.national_evidence_binding_guard() FROM PUBLIC;
CREATE TRIGGER national_evidence_binding_guard BEFORE INSERT ON rockdev.detector_evidence_photos
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_evidence_binding_guard();
DO $$ DECLARE object_name text; BEGIN
  FOREACH object_name IN ARRAY ARRAY['national_detector_profiles','national_detector_receipts','national_detector_runs',
    'national_detector_candidates','national_detector_reviews','national_detector_training_snapshots'] LOOP
    EXECUTE format('CREATE TRIGGER national_immutable BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record()',object_name);
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
      EXECUTE format('GRANT SELECT,INSERT ON rockdev.%I TO rockdev_api',object_name);
    END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT,UPDATE ON rockdev.national_detector_jobs TO rockdev_api;
  END IF;
END $$;
