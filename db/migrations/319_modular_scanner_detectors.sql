-- Existing classes remain immutable historical evidence. New detections state
-- their geometric scope and interpretation separately from physical place kind.
ALTER TABLE rockdev.discovery_objects DROP CONSTRAINT discovery_objects_initial_kind_check;
ALTER TABLE rockdev.discovery_objects ADD CONSTRAINT discovery_objects_initial_kind_check
  CHECK(initial_kind IN ('BOULDER','CLIFF_TO_APRON','LOW_CLIFF','CLIMBING_FEATURE','SCOUTING_AREA'));
ALTER TABLE rockdev.discovery_candidates DROP CONSTRAINT discovery_candidates_kind_check;
ALTER TABLE rockdev.discovery_candidates ADD CONSTRAINT discovery_candidates_kind_check
  CHECK(kind IN ('BOULDER','CLIFF_TO_APRON','LOW_CLIFF','CLIMBING_FEATURE','SCOUTING_AREA'));
ALTER TABLE rockdev.discovery_context_assessments DROP CONSTRAINT discovery_context_assessments_kind_check;
ALTER TABLE rockdev.discovery_context_assessments ADD CONSTRAINT discovery_context_assessments_kind_check
  CHECK(kind IN ('BOULDER','CLIFF_TO_APRON','LOW_CLIFF','CLIMBING_FEATURE','SCOUTING_AREA'));
CREATE TABLE rockdev.scanner_detector_qualifications (
  receipt_sha256 text PRIMARY KEY CHECK(receipt_sha256 ~ '^[a-f0-9]{64}$'),
  detector text NOT NULL CHECK(detector IN ('STEEP_FACES','HEIGHT_DISCONTINUITIES','ISOLATED_RELIEF','COMPLEX_CLUSTERS','ROCKFALL_RECEIVING','WEATHERED_BEDROCK')),
  algorithm_sha256 text NOT NULL CHECK(algorithm_sha256 ~ '^[a-f0-9]{64}$'),
  benchmark_sha256 text NOT NULL CHECK(benchmark_sha256 ~ '^[a-f0-9]{64}$'),
  receipt jsonb NOT NULL,
  source_job_ids uuid[] NOT NULL CHECK(cardinality(source_job_ids)>0),
  accepted_by uuid NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.scanner_detector_activations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  detector text NOT NULL CHECK(detector IN ('STEEP_FACES','HEIGHT_DISCONTINUITIES','ISOLATED_RELIEF','COMPLEX_CLUSTERS','ROCKFALL_RECEIVING','WEATHERED_BEDROCK')),
  enabled boolean NOT NULL,
  qualification_sha256 text REFERENCES rockdev.scanner_detector_qualifications(receipt_sha256),
  actor_user_id uuid NOT NULL,
  reason text NOT NULL,
  activated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK(NOT enabled OR qualification_sha256 IS NOT NULL)
);
CREATE VIEW rockdev.current_scanner_detector_activations AS
  SELECT DISTINCT ON(detector) * FROM rockdev.scanner_detector_activations ORDER BY detector,id DESC;
CREATE FUNCTION rockdev.guard_detector_activation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.enabled AND NOT EXISTS(SELECT 1 FROM rockdev.scanner_detector_qualifications q
    WHERE q.receipt_sha256=NEW.qualification_sha256 AND q.detector=NEW.detector
      AND q.receipt->>'passed'='true' AND q.receipt->>'independentFieldEvidence'='true'
      AND q.receipt->>'fullyReviewedCoverage'='true') THEN
    RAISE EXCEPTION 'Independent reviewed field qualification is required for each detector';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER detector_activation_qualified BEFORE INSERT ON rockdev.scanner_detector_activations
  FOR EACH ROW EXECUTE FUNCTION rockdev.guard_detector_activation();
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['scanner_detector_qualifications','scanner_detector_activations'] LOOP
    EXECUTE format('CREATE TRIGGER immutable_record BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change()',t);
    EXECUTE format('CREATE TRIGGER immutable_truncate BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change()',t);
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT ON rockdev.scanner_detector_qualifications,rockdev.scanner_detector_activations TO rockdev_api;
    GRANT SELECT ON rockdev.current_scanner_detector_activations TO rockdev_api;
    GRANT USAGE,SELECT ON SEQUENCE rockdev.scanner_detector_activations_id_seq TO rockdev_api;
  END IF;
END $$;
-- No detector is activated by this migration, a bootstrap policy or a source
-- location. Each independently passing detector can be released immediately.
