-- Discovery leads have outcomes, not climbing-place lifecycle stages.
CREATE TABLE rockdev.opportunity_consumptions (
  object_id uuid PRIMARY KEY REFERENCES rockdev.discovery_objects(id),
  candidate_id uuid NOT NULL REFERENCES rockdev.discovery_candidates(id),
  outcome text NOT NULL CHECK(outcome IN ('SUCCEEDED','BUSTED')),
  scope text NOT NULL CHECK(scope IN ('AREA','DIRECT')),
  target_kind text NOT NULL CHECK(target_kind IN ('BOULDER','CLIFF')),
  place_id text,
  request_id uuid NOT NULL UNIQUE,request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[a-f0-9]{64}$'),
  actor_id text NOT NULL,
  evidence jsonb NOT NULL,
  consumed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK((outcome='SUCCEEDED')=(place_id IS NOT NULL))
);
CREATE TABLE rockdev.opportunity_provenance_outbox (
  object_id uuid NOT NULL REFERENCES rockdev.opportunity_consumptions(object_id),
  place_id text NOT NULL,
  origin jsonb NOT NULL,
  delivered_at timestamptz,
  PRIMARY KEY(object_id,place_id)
);
CREATE TABLE rockdev.opportunity_conversion_intents (
  object_id uuid PRIMARY KEY REFERENCES rockdev.discovery_objects(id),candidate_id uuid NOT NULL,
  request_id uuid NOT NULL UNIQUE,request_sha256 text NOT NULL,actor_id text NOT NULL,
  record jsonb NOT NULL,evidence jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX opportunity_consumptions_time ON rockdev.opportunity_consumptions(consumed_at DESC);
CREATE INDEX opportunity_consumptions_place ON rockdev.opportunity_consumptions(place_id) WHERE place_id IS NOT NULL;
CREATE INDEX opportunity_provenance_pending ON rockdev.opportunity_provenance_outbox(object_id) WHERE delivered_at IS NULL;
CREATE TRIGGER opportunity_consumptions_immutable BEFORE UPDATE OR DELETE ON rockdev.opportunity_consumptions
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER opportunity_conversion_intents_immutable BEFORE UPDATE OR DELETE ON rockdev.opportunity_conversion_intents
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
DO $$ DECLARE role text; BEGIN
  FOREACH role IN ARRAY ARRAY['rockdev_api','rockdev_operator'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role) THEN
      EXECUTE format('GRANT SELECT,INSERT ON rockdev.opportunity_consumptions,rockdev.opportunity_conversion_intents TO %I',role);
      EXECUTE format('GRANT SELECT,INSERT,UPDATE ON rockdev.opportunity_provenance_outbox TO %I',role);
    END IF;
  END LOOP;
END $$;

-- Direct conversions participate in the same retained identity associations as previous reviews.
CREATE OR REPLACE VIEW rockdev.discovery_reviewed_objects AS
 SELECT object_id,place_id,place_kind FROM rockdev.discovery_place_reviews
 UNION ALL SELECT object_id,place_id,'CLIFF'::text FROM rockdev.cliff_candidate_reviews
 UNION ALL SELECT m.object_id,m.boulder_id,'BOULDER'::text FROM rockdev.discovery_place_matches m
 WHERE NOT EXISTS(SELECT 1 FROM rockdev.discovery_place_reviews r WHERE r.object_id=m.object_id)
 AND NOT EXISTS(SELECT 1 FROM rockdev.cliff_candidate_reviews r WHERE r.object_id=m.object_id)
 AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_place_match_retirements r WHERE r.object_id=m.object_id)
 UNION ALL SELECT c.object_id,c.place_id::uuid,c.target_kind FROM rockdev.opportunity_consumptions c
 WHERE c.scope='DIRECT' AND c.outcome='SUCCEEDED';

CREATE TRIGGER opportunity_consumptions_no_truncate BEFORE TRUNCATE ON rockdev.opportunity_consumptions
 FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER opportunity_conversion_intents_no_truncate BEFORE TRUNCATE ON rockdev.opportunity_conversion_intents
 FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
