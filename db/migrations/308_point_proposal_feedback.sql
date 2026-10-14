-- Human-confirmed places are useful even when the detector proposed nothing.
-- These partial positives evaluate proposal recall; they are not fabricated
-- candidate features, negative terrain labels, or ranker training examples.
CREATE TABLE rockdev.discovery_point_proposal_examples (
 id uuid PRIMARY KEY,object_id uuid NOT NULL REFERENCES rockdev.discovery_objects(id),
 observation_id uuid NOT NULL REFERENCES rockdev.discovery_observations(id),
 scan_job_id uuid NOT NULL REFERENCES rockdev.discovery_jobs(id),source_sha256 text NOT NULL,
 scanner_revision text NOT NULL REFERENCES rockdev.discovery_scanner_revisions(id),
 kind text NOT NULL CHECK(kind IN('BOULDER','LOW_CLIFF')),location public.geometry(Point,4326) NOT NULL,
 presence boolean NOT NULL CHECK(presence),spatial_group text NOT NULL,
 partition text NOT NULL CHECK(partition IN('TRAIN','VALIDATION','TEST','BUFFER')),
 source_support text NOT NULL CHECK(source_support IN('ASSESSED','SOURCE_AVAILABLE_SUPPORT_UNVERIFIED')),
 provenance jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),UNIQUE(observation_id,scan_job_id)
);
CREATE INDEX discovery_point_proposal_examples_location ON rockdev.discovery_point_proposal_examples USING gist(location);
CREATE TRIGGER immutable_record BEFORE UPDATE OR DELETE ON rockdev.discovery_point_proposal_examples
 FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON rockdev.discovery_point_proposal_examples
 FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
REVOKE ALL ON rockdev.discovery_point_proposal_examples FROM PUBLIC;
GRANT SELECT,INSERT ON rockdev.discovery_point_proposal_examples TO rockdev_api;
GRANT SELECT ON rockdev.discovery_point_proposal_examples TO rockdev_operator;

CREATE FUNCTION rockdev.requeue_point_source_feedback() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE bounds jsonb;crs integer;extent public.geometry;
BEGIN
 IF NEW.measurement_kind<>'POINTS' THEN RETURN NEW;END IF;
 bounds:=NEW.evidence->'coreBounds';crs:=substring(NEW.evidence->>'crs' from 6)::integer;
 extent:=ST_Transform(ST_MakeEnvelope((bounds->>0)::float,(bounds->>1)::float,(bounds->>2)::float,(bounds->>3)::float,crs),4326);
 UPDATE rockdev.discovery_use_feedback f SET state='QUEUED',updated_at=clock_timestamp()
 FROM rockdev.discovery_effective_observations o WHERE f.object_id=o.object_id AND f.observation_id=o.id
  AND f.state IN('WAITING_SOURCE','HELD_OUT','APPLIED') AND o.presence='PRESENT'
  AND ST_Covers(extent,ST_GeomFromGeoJSON(o.observation->'location'));
 RETURN NEW;
END $$;
CREATE TRIGGER requeue_point_source_feedback AFTER INSERT ON rockdev.discovery_scan_metrics
 FOR EACH ROW EXECUTE FUNCTION rockdev.requeue_point_source_feedback();
REVOKE ALL ON FUNCTION rockdev.requeue_point_source_feedback() FROM PUBLIC;
UPDATE rockdev.discovery_use_feedback f SET state='QUEUED',updated_at=clock_timestamp()
 FROM rockdev.discovery_effective_observations o WHERE o.id=f.observation_id AND o.presence='PRESENT' AND f.state='WAITING_SOURCE';
