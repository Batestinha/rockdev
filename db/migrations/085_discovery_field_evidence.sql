ALTER TABLE rockdev.detector_evidence_upload_intents
  DROP CONSTRAINT rockdev_detector_evidence_one_candidate_epoch,
  ADD COLUMN discovery_object_id uuid REFERENCES rockdev.discovery_objects(id),
  ADD CONSTRAINT rockdev_detector_evidence_one_candidate_epoch
    CHECK(num_nonnulls(candidate_id,candidate_v4_id,national_candidate_id,discovery_object_id)=1);
ALTER TABLE rockdev.detector_evidence_photos
  DROP CONSTRAINT rockdev_detector_evidence_photo_one_candidate_epoch,
  ADD COLUMN discovery_object_id uuid REFERENCES rockdev.discovery_objects(id),
  ADD CONSTRAINT rockdev_detector_evidence_photo_one_candidate_epoch
    CHECK(num_nonnulls(candidate_id,candidate_v4_id,national_candidate_id,discovery_object_id)=1);
CREATE INDEX discovery_evidence_intent_object ON rockdev.detector_evidence_upload_intents(discovery_object_id) WHERE discovery_object_id IS NOT NULL;
CREATE INDEX discovery_evidence_photo_object ON rockdev.detector_evidence_photos(discovery_object_id) WHERE discovery_object_id IS NOT NULL;
CREATE FUNCTION rockdev.discovery_evidence_binding_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.discovery_object_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM rockdev.detector_evidence_upload_intents i WHERE i.id=NEW.upload_intent_id
      AND i.discovery_object_id=NEW.discovery_object_id AND i.actor_user_id=NEW.uploader_user_id
      AND i.captured_at=NEW.captured_at
  ) THEN RAISE EXCEPTION 'discovery field evidence must match its immutable upload intent'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.discovery_evidence_binding_guard() FROM PUBLIC;
CREATE TRIGGER discovery_evidence_binding_guard BEFORE INSERT ON rockdev.detector_evidence_photos
  FOR EACH ROW EXECUTE FUNCTION rockdev.discovery_evidence_binding_guard();
CREATE TABLE rockdev.discovery_boulder_links (
  boulder_id uuid PRIMARY KEY REFERENCES rockdev.boulders(id), object_id uuid NOT NULL REFERENCES rockdev.discovery_objects(id),
  observation_id uuid REFERENCES rockdev.discovery_observations(id), actor_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX discovery_boulder_link_object ON rockdev.discovery_boulder_links(object_id);
CREATE TABLE rockdev.discovery_object_assessments (
  id uuid PRIMARY KEY, object_id uuid NOT NULL REFERENCES rockdev.discovery_objects(id),
  observation_id uuid NOT NULL REFERENCES rockdev.discovery_observations(id),
  geology jsonb NOT NULL, geological_gate jsonb NOT NULL, exclusion_reasons text[] NOT NULL,
  excluded boolean NOT NULL, score_adjustment double precision NOT NULL CHECK(score_adjustment BETWEEN -.2 AND .2),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), UNIQUE(observation_id)
);
CREATE INDEX discovery_assessment_object ON rockdev.discovery_object_assessments(object_id,created_at DESC,id DESC);
CREATE TRIGGER discovery_assessment_immutable BEFORE UPDATE OR DELETE ON rockdev.discovery_object_assessments
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER discovery_assessment_no_truncate BEFORE TRUNCATE ON rockdev.discovery_object_assessments
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER discovery_boulder_link_immutable BEFORE UPDATE OR DELETE ON rockdev.discovery_boulder_links
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER discovery_boulder_link_no_truncate BEFORE TRUNCATE ON rockdev.discovery_boulder_links
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT ON rockdev.discovery_boulder_links,rockdev.discovery_object_assessments TO rockdev_api;
  END IF;
END $$;
