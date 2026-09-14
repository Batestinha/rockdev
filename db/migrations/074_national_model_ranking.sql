-- Predictions are derived, immutable, and separate from human field labels.
CREATE TABLE rockdev.national_model_ranking_work (
  snapshot_id uuid PRIMARY KEY REFERENCES rockdev.national_detector_models(snapshot_id),
  lease_id uuid, lease_until timestamptz, suspended boolean NOT NULL DEFAULT false,
  retry_after timestamptz NOT NULL DEFAULT 'epoch', CHECK((lease_id IS NULL)=(lease_until IS NULL))
);
CREATE TABLE rockdev.national_candidate_predictions (
  snapshot_id uuid NOT NULL REFERENCES rockdev.national_detector_models(snapshot_id),
  candidate_id uuid NOT NULL REFERENCES rockdev.national_detector_candidates(id),
  feature_sha256 text NOT NULL, model_sha256 text NOT NULL,
  heuristic_score double precision NOT NULL CHECK(heuristic_score BETWEEN 0 AND 1),
  model_score double precision NOT NULL CHECK(model_score BETWEEN 0 AND 1),
  ensemble_score double precision NOT NULL CHECK(ensemble_score BETWEEN 0 AND 1),
  receipt_sha256 text NOT NULL, predicted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(snapshot_id,candidate_id)
);
CREATE TRIGGER national_prediction_immutable BEFORE UPDATE OR DELETE ON rockdev.national_candidate_predictions
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER national_no_truncate BEFORE TRUNCATE ON rockdev.national_candidate_predictions
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
  GRANT SELECT,INSERT ON rockdev.national_candidate_predictions TO rockdev_api;
  GRANT SELECT,INSERT,UPDATE ON rockdev.national_model_ranking_work TO rockdev_api;
END IF; END $$;
