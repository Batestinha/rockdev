-- Separate cliff candidates and qualifications. No detector is activated here.
ALTER TABLE rockdev.discovery_objects DROP CONSTRAINT discovery_objects_initial_kind_check;
ALTER TABLE rockdev.discovery_objects ADD CONSTRAINT discovery_objects_initial_kind_check CHECK (initial_kind IN ('BOULDER','CLIFF_TO_APRON','LOW_CLIFF','CLIMBING_FEATURE','SCOUTING_AREA','POTENTIAL_CLIFF'));
ALTER TABLE rockdev.discovery_candidates DROP CONSTRAINT discovery_candidates_kind_check;
ALTER TABLE rockdev.discovery_candidates ADD CONSTRAINT discovery_candidates_kind_check CHECK (kind IN ('BOULDER','CLIFF_TO_APRON','LOW_CLIFF','CLIMBING_FEATURE','SCOUTING_AREA','POTENTIAL_CLIFF'));
ALTER TABLE rockdev.discovery_context_assessments DROP CONSTRAINT discovery_context_assessments_kind_check;
ALTER TABLE rockdev.discovery_context_assessments ADD CONSTRAINT discovery_context_assessments_kind_check CHECK (kind IN ('BOULDER','CLIFF_TO_APRON','LOW_CLIFF','CLIMBING_FEATURE','SCOUTING_AREA','POTENTIAL_CLIFF'));
ALTER TABLE rockdev.scanner_detector_qualifications DROP CONSTRAINT scanner_detector_qualifications_detector_check;
ALTER TABLE rockdev.scanner_detector_qualifications ADD CONSTRAINT scanner_detector_qualifications_detector_check CHECK(detector IN ('STEEP_FACES','HEIGHT_DISCONTINUITIES','ISOLATED_RELIEF','COMPLEX_CLUSTERS','ROCKFALL_RECEIVING','WEATHERED_BEDROCK','CLIFF_FACES'));
ALTER TABLE rockdev.scanner_detector_activations DROP CONSTRAINT scanner_detector_activations_detector_check;
ALTER TABLE rockdev.scanner_detector_activations ADD CONSTRAINT scanner_detector_activations_detector_check CHECK(detector IN ('STEEP_FACES','HEIGHT_DISCONTINUITIES','ISOLATED_RELIEF','COMPLEX_CLUSTERS','ROCKFALL_RECEIVING','WEATHERED_BEDROCK','CLIFF_FACES'));

-- Durable command basis survives a lost owner acknowledgement or a newer scan.
CREATE TABLE rockdev.cliff_candidate_review_intents (
 object_id uuid PRIMARY KEY REFERENCES rockdev.discovery_objects(id),
 candidate_id uuid NOT NULL REFERENCES rockdev.discovery_candidates(id),
 request_id uuid NOT NULL UNIQUE,request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[a-f0-9]{64}$'),
 actor_user_id uuid NOT NULL,record jsonb NOT NULL,evidence jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER immutable_record BEFORE UPDATE OR DELETE ON rockdev.cliff_candidate_review_intents FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER immutable_truncate BEFORE TRUNCATE ON rockdev.cliff_candidate_review_intents FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();
GRANT SELECT,INSERT ON rockdev.cliff_candidate_review_intents TO rockdev_api;
CREATE TABLE rockdev.cliff_candidate_reviews (
 object_id uuid PRIMARY KEY REFERENCES rockdev.discovery_objects(id),
 candidate_id uuid NOT NULL REFERENCES rockdev.discovery_candidates(id),
 place_id uuid NOT NULL UNIQUE, request_id uuid NOT NULL UNIQUE,
 request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[a-f0-9]{64}$'),
 actor_user_id uuid NOT NULL,evidence jsonb NOT NULL,response_snapshot jsonb NOT NULL,
 reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER immutable_record BEFORE UPDATE OR DELETE ON rockdev.cliff_candidate_reviews FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER immutable_truncate BEFORE TRUNCATE ON rockdev.cliff_candidate_reviews FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();
GRANT SELECT,INSERT ON rockdev.cliff_candidate_reviews TO rockdev_api;
CREATE OR REPLACE VIEW rockdev.discovery_reviewed_objects AS
 SELECT object_id,place_id,place_kind FROM rockdev.discovery_place_reviews
 UNION ALL SELECT object_id,place_id,'CLIFF'::text FROM rockdev.cliff_candidate_reviews
 UNION ALL SELECT m.object_id,m.boulder_id,'BOULDER'::text FROM rockdev.discovery_place_matches m
 WHERE NOT EXISTS(SELECT 1 FROM rockdev.discovery_place_reviews r WHERE r.object_id=m.object_id)
 AND NOT EXISTS(SELECT 1 FROM rockdev.cliff_candidate_reviews r WHERE r.object_id=m.object_id)
 AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_place_match_retirements r WHERE r.object_id=m.object_id);
