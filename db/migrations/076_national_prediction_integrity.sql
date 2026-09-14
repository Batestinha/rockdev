CREATE FUNCTION rockdev.national_ranking_identity_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP<>'UPDATE' OR NEW.snapshot_id IS DISTINCT FROM OLD.snapshot_id THEN RAISE EXCEPTION 'national ranking identity is immutable'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.national_ranking_identity_guard() FROM PUBLIC;
CREATE TRIGGER national_ranking_identity BEFORE UPDATE OR DELETE ON rockdev.national_model_ranking_work
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_ranking_identity_guard();
CREATE TRIGGER national_no_truncate BEFORE TRUNCATE ON rockdev.national_model_ranking_work
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE FUNCTION rockdev.national_prediction_binding_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.receipt_sha256 !~ '^[a-f0-9]{64}$' OR NOT EXISTS(
    SELECT 1 FROM rockdev.national_detector_candidates c JOIN rockdev.national_detector_jobs j ON j.id=c.job_id
    JOIN rockdev.national_detector_profiles p ON p.id=j.profile_id
    JOIN rockdev.national_detector_training_snapshots t ON t.profile_sha256=p.profile_sha256
    JOIN rockdev.national_detector_models model ON model.snapshot_id=t.id
    WHERE c.id=NEW.candidate_id AND c.feature_sha256=NEW.feature_sha256 AND t.id=NEW.snapshot_id
      AND model.receipt->>'modelSha256'=NEW.model_sha256) THEN
    RAISE EXCEPTION 'prediction must bind the exact source geography, model and retained feature';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.national_prediction_binding_guard() FROM PUBLIC;
CREATE TRIGGER national_prediction_binding BEFORE INSERT ON rockdev.national_candidate_predictions
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_prediction_binding_guard();
ALTER TABLE rockdev.national_raw_events ADD CHECK(evidence_sha256=rockdev.canonical_json_sha256(evidence));
