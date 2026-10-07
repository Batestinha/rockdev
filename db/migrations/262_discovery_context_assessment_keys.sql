-- Admission needs identity keys, not the large immutable geology/evidence rows.
-- A covering index on those rows still fetches their heap when visibility bits
-- are unset (for example after a restore or new context assessments). Keep a
-- compact transactional projection so cold admission reads remain bounded.
CREATE TABLE rockdev.discovery_context_assessment_keys (
  assessment_id uuid PRIMARY KEY REFERENCES rockdev.discovery_context_assessments(id),
  candidate_id uuid NOT NULL,
  observation_id uuid,
  context_epoch bigint NOT NULL
);
CREATE INDEX discovery_context_assessment_keys_epoch
  ON rockdev.discovery_context_assessment_keys(context_epoch,candidate_id)
  INCLUDE(observation_id);

CREATE FUNCTION rockdev.capture_discovery_context_assessment_key() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  INSERT INTO rockdev.discovery_context_assessment_keys(assessment_id,candidate_id,observation_id,context_epoch)
    VALUES(NEW.id,NEW.candidate_id,NEW.observation_id,NEW.context_epoch);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.capture_discovery_context_assessment_key() FROM PUBLIC;
CREATE TRIGGER discovery_context_assessment_keys_capture
  AFTER INSERT ON rockdev.discovery_context_assessments
  FOR EACH ROW EXECUTE FUNCTION rockdev.capture_discovery_context_assessment_key();

-- CREATE TRIGGER holds the writer-conflicting lock until the migration commits,
-- so this backfill and all subsequent inserts leave no unprojected assessments.
INSERT INTO rockdev.discovery_context_assessment_keys(assessment_id,candidate_id,observation_id,context_epoch)
  SELECT id,candidate_id,observation_id,context_epoch FROM rockdev.discovery_context_assessments;

CREATE TRIGGER discovery_context_assessment_keys_immutable
  BEFORE UPDATE OR DELETE ON rockdev.discovery_context_assessment_keys
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER discovery_context_assessment_keys_no_truncate
  BEFORE TRUNCATE ON rockdev.discovery_context_assessment_keys
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
GRANT SELECT ON rockdev.discovery_context_assessment_keys TO rockdev_api;
ANALYZE rockdev.discovery_context_assessment_keys;
