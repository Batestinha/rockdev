-- An unsure observation remains immutable, while a later field visit can decide it.
-- The existing partial unique index still admits only one decisive candidate review.
ALTER TABLE rockdev.national_detector_reviews
  DROP CONSTRAINT national_detector_reviews_candidate_id_actor_user_id_key,
  ADD CONSTRAINT national_review_request UNIQUE(candidate_id,actor_user_id,request_sha256);
