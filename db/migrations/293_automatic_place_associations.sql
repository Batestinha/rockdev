-- Associations add provenance without changing original candidates or claiming
-- a field visit. One discovery identity can belong to only one physical place.
CREATE TABLE rockdev.discovery_place_matches (
 object_id uuid PRIMARY KEY REFERENCES rockdev.discovery_objects(id),
 boulder_id uuid NOT NULL REFERENCES rockdev.boulders(id),
 candidate_id uuid NOT NULL REFERENCES rockdev.discovery_candidates(id),
 geometry_revision integer NOT NULL,
 stage_decision_id uuid REFERENCES rockdev.physical_place_stage_decisions(id),
 policy text NOT NULL CHECK(policy='unique-containing-footprint-v1'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX discovery_place_match_boulder ON rockdev.discovery_place_matches(boulder_id);
CREATE TRIGGER discovery_place_match_immutable BEFORE UPDATE OR DELETE ON rockdev.discovery_place_matches
 FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER discovery_place_match_no_truncate BEFORE TRUNCATE ON rockdev.discovery_place_matches
 FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TABLE rockdev.discovery_place_match_retirements (
 object_id uuid PRIMARY KEY REFERENCES rockdev.discovery_place_matches(object_id),
 reason text NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER discovery_place_match_retirement_immutable BEFORE UPDATE OR DELETE ON rockdev.discovery_place_match_retirements
 FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER discovery_place_match_retirement_no_truncate BEFORE TRUNCATE ON rockdev.discovery_place_match_retirements
 FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE FUNCTION rockdev.retire_discovery_place_match(object_id uuid,reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE matched rockdev.discovery_place_matches;
BEGIN
 SELECT * INTO matched FROM rockdev.discovery_place_matches m WHERE m.object_id=$1;
 IF matched IS NULL OR EXISTS(SELECT 1 FROM rockdev.discovery_place_reviews r WHERE r.object_id=$1) THEN RETURN; END IF;
 INSERT INTO rockdev.discovery_place_match_retirements(object_id,reason) VALUES($1,$2) ON CONFLICT DO NOTHING;
 IF FOUND THEN
  INSERT INTO rockdev.discovery_boulder_changes(object_id,boulder_id,location,tombstoned)
   SELECT $1,b.id,b.location,false FROM rockdev.boulders b WHERE b.id=matched.boulder_id;
 END IF;
END $$;
REVOKE ALL ON rockdev.discovery_place_match_retirements FROM PUBLIC;
REVOKE ALL ON FUNCTION rockdev.retire_discovery_place_match(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rockdev.retire_discovery_place_match(uuid,text) TO rockdev_api,rockdev_mergin_worker;
CREATE OR REPLACE VIEW rockdev.discovery_reviewed_objects AS
 SELECT object_id,place_id,place_kind FROM rockdev.discovery_place_reviews
 UNION ALL SELECT m.object_id,m.boulder_id,'BOULDER'::text FROM rockdev.discovery_place_matches m
 WHERE NOT EXISTS(SELECT 1 FROM rockdev.discovery_place_reviews r WHERE r.object_id=m.object_id)
 AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_place_match_retirements r WHERE r.object_id=m.object_id);
CREATE TABLE rockdev.discovery_place_match_queue (
 boulder_id uuid PRIMARY KEY REFERENCES rockdev.boulders(id),
 state text NOT NULL DEFAULT 'QUEUED' CHECK(state IN ('QUEUED','MATCHED','AMBIGUOUS','WAITING_CANDIDATE','UNAVAILABLE')),
 detail text NOT NULL DEFAULT '',updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX discovery_place_match_pending ON rockdev.discovery_place_match_queue(updated_at,boulder_id) WHERE state='QUEUED';
CREATE FUNCTION rockdev.queue_discovery_place_match() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_TABLE_NAME='discovery_jobs' THEN
  IF NEW.kind<>'SCAN' OR NEW.state<>'COMPLETED' OR OLD.state='COMPLETED' THEN RETURN NEW; END IF;
  INSERT INTO rockdev.discovery_place_match_queue(boulder_id)
   SELECT DISTINCT b.id FROM rockdev.discovery_candidates c JOIN rockdev.boulders b
     ON b.location && c.footprint AND ST_Covers(c.footprint,b.location)
   WHERE c.job_id=NEW.id AND c.kind=b.feature_kind AND b.place_epoch=2 AND b.tombstoned_at IS NULL
     AND NOT rockdev.product_place_is_quarantined(NULL,b.id)
   ON CONFLICT(boulder_id) DO UPDATE SET state='QUEUED',updated_at=clock_timestamp();
 ELSE
  IF NEW.place_epoch=2 THEN
   INSERT INTO rockdev.discovery_place_match_queue(boulder_id) VALUES(NEW.id)
    ON CONFLICT(boulder_id) DO UPDATE SET state='QUEUED',updated_at=clock_timestamp();
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER queue_discovery_place_match AFTER INSERT OR UPDATE OF location,feature_kind,standalone_lifecycle,tombstoned_at ON rockdev.boulders
 FOR EACH ROW EXECUTE FUNCTION rockdev.queue_discovery_place_match();
CREATE TRIGGER queue_discovery_scan_place_matches AFTER UPDATE OF state ON rockdev.discovery_jobs
 FOR EACH ROW EXECUTE FUNCTION rockdev.queue_discovery_place_match();
INSERT INTO rockdev.discovery_place_match_queue(boulder_id)
 SELECT id FROM rockdev.boulders WHERE place_epoch=2 AND location IS NOT NULL AND tombstoned_at IS NULL
 AND NOT rockdev.product_place_is_quarantined(NULL,id);
REVOKE ALL ON rockdev.discovery_place_matches,rockdev.discovery_place_match_queue FROM PUBLIC;
REVOKE ALL ON FUNCTION rockdev.queue_discovery_place_match() FROM PUBLIC;
GRANT SELECT,INSERT ON rockdev.discovery_place_matches TO rockdev_api,rockdev_mergin_worker;
GRANT SELECT,INSERT,UPDATE ON rockdev.discovery_place_match_queue TO rockdev_api,rockdev_mergin_worker;
DO $$ DECLARE reader text; BEGIN
 FOREACH reader IN ARRAY ARRAY['rockdev_api','rockdev_map_pack_worker','rockdev_operator','rockdev_mergin_worker'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=reader) THEN
   EXECUTE format('GRANT SELECT ON rockdev.discovery_place_matches,rockdev.discovery_place_match_retirements,rockdev.discovery_place_match_queue,rockdev.discovery_reviewed_objects TO %I',reader);
  END IF;
 END LOOP;
END $$;

-- Multiple retained scanner identities for one physical boulder count once.
CREATE OR REPLACE FUNCTION rockdev.discovery_rockfall_feedback(p_object_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  WITH area AS (SELECT o.location,o.created_at,(p.policy->>'rockfallFeedbackRadiusMetres')::float radius
    FROM rockdev.discovery_objects o CROSS JOIN rockdev.discovery_feedback_policy p WHERE o.id=p_object_id AND o.initial_kind='CLIFF_TO_APRON'),
  finds AS (SELECT count(DISTINCT b.id)::int n
    FROM area a JOIN rockdev.boulders b ON public.ST_DWithin(b.location::public.geography,a.location::public.geography,a.radius)
    LEFT JOIN rockdev.discovery_reviewed_objects review ON review.place_id=b.id AND review.place_kind='BOULDER'
    LEFT JOIN rockdev.discovery_boulder_links link ON link.boulder_id=b.id
    LEFT JOIN rockdev.discovery_objects obj ON obj.boulder_id=b.id
    WHERE b.place_epoch=2 AND b.feature_kind='BOULDER' AND b.tombstoned_at IS NULL
      AND b.standalone_lifecycle NOT IN ('BUSTED','ARCHIVED') AND NOT rockdev.product_place_is_quarantined(NULL,b.id) AND b.created_at>a.created_at)
  SELECT jsonb_build_object('radiusMetres',radius,'boulderCount',n,'scoreContribution',least(.2,n*.04)) FROM area,finds
$$;
