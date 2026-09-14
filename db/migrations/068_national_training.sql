-- National examples follow verified source/profile geography, never place ancestry.
CREATE TABLE rockdev.national_manual_feature_jobs (
  id uuid PRIMARY KEY, job_key text NOT NULL UNIQUE CHECK(job_key ~ '^[a-f0-9]{64}$'),
  boulder_id uuid NOT NULL REFERENCES rockdev.boulders(id), geometry_revision bigint NOT NULL,
  profile_id uuid NOT NULL REFERENCES rockdev.national_detector_profiles(id),
  location public.geometry(Point,4326) NOT NULL, crs integer NOT NULL,
  cell_x integer NOT NULL, cell_y integer NOT NULL,
  lease_id uuid, lease_until timestamptz, retry_after timestamptz NOT NULL DEFAULT 'epoch',
  attempts integer NOT NULL DEFAULT 0, completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(boulder_id,geometry_revision,profile_id), CHECK((lease_id IS NULL)=(lease_until IS NULL))
);
CREATE TABLE rockdev.national_manual_features (
  job_id uuid PRIMARY KEY REFERENCES rockdev.national_manual_feature_jobs(id),
  receipt_sha256 text NOT NULL, receipt jsonb NOT NULL, channels jsonb,
  feature_sha256 text, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.national_training_work (
  snapshot_id uuid PRIMARY KEY REFERENCES rockdev.national_detector_training_snapshots(id),
  lease_id uuid, lease_until timestamptz, retry_after timestamptz NOT NULL DEFAULT 'epoch',
  attempts integer NOT NULL DEFAULT 0, completed_at timestamptz, failure_code text,
  CHECK((lease_id IS NULL)=(lease_until IS NULL))
);
CREATE TABLE rockdev.national_detector_models (
  snapshot_id uuid PRIMARY KEY REFERENCES rockdev.national_detector_training_snapshots(id),
  receipt_sha256 text NOT NULL UNIQUE, receipt jsonb NOT NULL,
  gate_passed boolean NOT NULL, published_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.national_model_activations (
  id uuid PRIMARY KEY, snapshot_id uuid NOT NULL REFERENCES rockdev.national_detector_models(snapshot_id),
  actor_user_id uuid NOT NULL, activated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.national_review_corrections (
  id uuid PRIMARY KEY, review_id uuid NOT NULL REFERENCES rockdev.national_detector_reviews(id),
  prior_correction_id uuid REFERENCES rockdev.national_review_corrections(id), actor_user_id uuid NOT NULL,
  label text NOT NULL CHECK(label IN ('POSITIVE','NEGATIVE','UNSURE')),
  reason text NOT NULL CHECK(length(reason) BETWEEN 10 AND 1000),
  request_sha256 text NOT NULL, request jsonb NOT NULL,
  corrected_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX national_correction_first ON rockdev.national_review_corrections(review_id) WHERE prior_correction_id IS NULL;
CREATE UNIQUE INDEX national_correction_next ON rockdev.national_review_corrections(prior_correction_id) WHERE prior_correction_id IS NOT NULL;
CREATE VIEW rockdev.national_effective_reviews WITH (security_invoker=true) AS
SELECT r.id, r.candidate_id, r.actor_user_id,
  COALESCE(c.label,r.label) AS label,
  COALESCE(c.request_sha256,r.request_sha256) AS request_sha256,
  COALESCE(c.corrected_at,r.reviewed_at) AS reviewed_at
FROM rockdev.national_detector_reviews r
LEFT JOIN LATERAL (SELECT label,request_sha256,corrected_at FROM rockdev.national_review_corrections
  WHERE review_id=r.id ORDER BY corrected_at DESC,id DESC LIMIT 1) c ON true;
-- Immutable rows include TRUNCATE protection; runtime roles have no deletion authority.
DO $$ DECLARE object_name text; BEGIN
  FOREACH object_name IN ARRAY ARRAY['national_manual_features','national_detector_models','national_model_activations',
    'national_review_corrections'] LOOP
    EXECUTE format('CREATE TRIGGER national_immutable BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record()',object_name);
    EXECUTE format('CREATE TRIGGER national_no_truncate BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record()',object_name);
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
      EXECUTE format('GRANT SELECT,INSERT ON rockdev.%I TO rockdev_api',object_name);
    END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT,UPDATE ON rockdev.national_manual_feature_jobs,rockdev.national_training_work TO rockdev_api;
    GRANT SELECT ON rockdev.national_effective_reviews TO rockdev_api;
  END IF;
END $$;
CREATE FUNCTION rockdev.national_learning_job_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP<>'UPDATE' THEN RAISE EXCEPTION 'national learning work cannot be removed'; END IF;
  IF (to_jsonb(NEW)-ARRAY['lease_id','lease_until','attempts','retry_after','failure_code','completed_at'])
    IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['lease_id','lease_until','attempts','retry_after','failure_code','completed_at'])
    OR (OLD.completed_at IS NOT NULL AND NEW IS DISTINCT FROM OLD) THEN
    RAISE EXCEPTION 'national learning work identity and completed work are immutable';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.national_learning_job_guard() FROM PUBLIC;
CREATE TRIGGER national_learning_job_guard BEFORE UPDATE OR DELETE ON rockdev.national_manual_feature_jobs FOR EACH ROW EXECUTE FUNCTION rockdev.national_learning_job_guard();
CREATE TRIGGER national_learning_job_guard BEFORE UPDATE OR DELETE ON rockdev.national_training_work FOR EACH ROW EXECUTE FUNCTION rockdev.national_learning_job_guard();
DO $$ DECLARE object_name text; BEGIN
  FOREACH object_name IN ARRAY ARRAY['national_manual_feature_jobs','national_training_work','national_detector_profiles',
    'national_detector_jobs','national_detector_receipts','national_detector_runs','national_detector_candidates',
    'national_detector_reviews','national_detector_training_snapshots'] LOOP
    EXECUTE format('CREATE TRIGGER national_no_truncate BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record()',object_name);
  END LOOP;
END $$;
