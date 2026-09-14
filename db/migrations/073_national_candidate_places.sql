-- A human-created Boulder retains its candidate, exact field decision and photo.
-- It can never be mistaken for an independently discovered training example.
CREATE TABLE rockdev.national_candidate_places (
  boulder_id uuid PRIMARY KEY REFERENCES rockdev.boulders(id),
  candidate_id uuid NOT NULL REFERENCES rockdev.national_detector_candidates(id),
  review_id uuid NOT NULL REFERENCES rockdev.national_detector_reviews(id),
  correction_id uuid REFERENCES rockdev.national_review_corrections(id),
  evidence_photo_id uuid NOT NULL REFERENCES rockdev.detector_evidence_photos(id),
  review_sha256 text NOT NULL CHECK(review_sha256 ~ '^[a-f0-9]{64}$'),
  actor_user_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE FUNCTION rockdev.national_candidate_place_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM rockdev.boulders b JOIN rockdev.national_detector_candidates c ON c.id=NEW.candidate_id
    JOIN rockdev.national_detector_reviews r ON r.id=NEW.review_id AND r.candidate_id=c.id
    LEFT JOIN rockdev.national_review_corrections amendment ON amendment.id=NEW.correction_id AND amendment.review_id=r.id
    WHERE b.id=NEW.boulder_id AND b.created_by=NEW.actor_user_id AND b.creation_origin='DIRECT' AND b.place_epoch=2
      AND (NEW.correction_id IS NULL OR amendment.id IS NOT NULL)
      AND COALESCE(amendment.label,r.label)='POSITIVE'
      AND COALESCE(amendment.request_sha256,r.request_sha256)=NEW.review_sha256
      AND COALESCE(amendment.request->'review'->>'evidenceId',r.evidence_photo_id::text)=NEW.evidence_photo_id::text
      AND ST_DWithin(b.location::geography,c.location::geography,50)) THEN
    RAISE EXCEPTION 'candidate place must retain its confirmed field decision and photograph';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.national_candidate_place_guard() FROM PUBLIC;
CREATE TRIGGER national_candidate_place_binding BEFORE INSERT ON rockdev.national_candidate_places
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_candidate_place_guard();
CREATE TRIGGER national_candidate_place_immutable BEFORE UPDATE OR DELETE ON rockdev.national_candidate_places
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER national_no_truncate BEFORE TRUNCATE ON rockdev.national_candidate_places
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
  GRANT SELECT,INSERT ON rockdev.national_candidate_places TO rockdev_api;
END IF; END $$;
