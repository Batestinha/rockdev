-- Qualify PostGIS objects inside the restricted trigger search path.
CREATE OR REPLACE FUNCTION rockdev.national_candidate_place_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM rockdev.boulders b JOIN rockdev.national_detector_candidates c ON c.id=NEW.candidate_id
    JOIN rockdev.national_detector_reviews r ON r.id=NEW.review_id AND r.candidate_id=c.id
    LEFT JOIN rockdev.national_review_corrections amendment ON amendment.id=NEW.correction_id AND amendment.review_id=r.id
    WHERE b.id=NEW.boulder_id AND b.created_by=NEW.actor_user_id AND b.creation_origin='DIRECT' AND b.place_epoch=2
      AND (NEW.correction_id IS NULL OR amendment.id IS NOT NULL)
      AND COALESCE(amendment.label,r.label)='POSITIVE'
      AND COALESCE(amendment.request_sha256,r.request_sha256)=NEW.review_sha256
      AND COALESCE(amendment.request->'review'->>'evidenceId',r.evidence_photo_id::text)=NEW.evidence_photo_id::text
      AND public.ST_DWithin(b.location::public.geography,c.location::public.geography,50)) THEN
    RAISE EXCEPTION 'candidate place must retain its confirmed field decision and photograph';
  END IF;
  RETURN NEW;
END $$;
