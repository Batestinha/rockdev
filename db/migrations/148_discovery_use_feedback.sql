CREATE TABLE rockdev.discovery_feedback_policy (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
  policy jsonb NOT NULL DEFAULT '{"manualMatchDistanceMetres":5,"rockfallSpacingMetres":50,"rockfallDirectExclusionMetres":25,"rockfallFeedbackRadiusMetres":50,"trainingCooldownMinutes":60}',
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),updated_by uuid
);
INSERT INTO rockdev.discovery_feedback_policy(singleton) VALUES(true);
-- Mutable delivery state only. Observations and each resulting source annotation
-- remain immutable. Waiting for source bytes must not spin the heavy scheduler.
CREATE TABLE rockdev.discovery_use_feedback (
  object_id uuid PRIMARY KEY REFERENCES rockdev.discovery_objects(id),
  observation_id uuid NOT NULL REFERENCES rockdev.discovery_observations(id),
  state text NOT NULL DEFAULT 'QUEUED' CHECK(state IN ('QUEUED','WAITING_SOURCE','APPLIED','NEAR_CANDIDATE','HELD_OUT','UNUSABLE')),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),detail text NOT NULL DEFAULT ''
);
CREATE INDEX discovery_use_feedback_queued ON rockdev.discovery_use_feedback(updated_at,object_id) WHERE state='QUEUED';
CREATE INDEX discovery_candidate_geography ON rockdev.discovery_candidates USING gist((location::public.geography));
CREATE INDEX discovery_boulder_feedback_geography ON rockdev.boulders USING gist((location::public.geography)) WHERE place_epoch=2 AND tombstoned_at IS NULL;
CREATE FUNCTION rockdev.discovery_queue_use_feedback() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.observation->>'kind' IN ('BOULDER','LOW_CLIFF') THEN
    INSERT INTO rockdev.discovery_use_feedback(object_id,observation_id) VALUES(NEW.object_id,NEW.id)
    ON CONFLICT(object_id) DO UPDATE SET observation_id=excluded.observation_id,state='QUEUED',updated_at=clock_timestamp(),detail='';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER discovery_observation_use_feedback AFTER INSERT ON rockdev.discovery_observations
  FOR EACH ROW EXECUTE FUNCTION rockdev.discovery_queue_use_feedback();
CREATE FUNCTION rockdev.discovery_wake_use_feedback() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  UPDATE rockdev.discovery_use_feedback f SET state='QUEUED',updated_at=clock_timestamp()
  FROM rockdev.discovery_observations o WHERE o.id=f.observation_id
    AND public.ST_Covers(NEW.bounds,public.ST_GeomFromGeoJSON(o.observation->'location'));
  RETURN NEW;
END $$;
CREATE TRIGGER discovery_scene_use_feedback AFTER INSERT ON rockdev.discovery_scenes
  FOR EACH ROW EXECUTE FUNCTION rockdev.discovery_wake_use_feedback();
INSERT INTO rockdev.discovery_use_feedback(object_id,observation_id)
  SELECT object_id,id FROM rockdev.discovery_effective_observations WHERE observation->>'kind' IN ('BOULDER','LOW_CLIFF');

-- Retain the complete detector policy as a reusable base. Spacing is a search
-- area policy only; it must never merge or suppress direct physical objects.
ALTER FUNCTION rockdev.discovery_effective_candidate_read(uuid[]) RENAME TO discovery_candidate_base_read;
CREATE FUNCTION rockdev.discovery_rockfall_feedback(p_object_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  WITH area AS (SELECT o.location,o.created_at,(p.policy->>'rockfallFeedbackRadiusMetres')::float radius
    FROM rockdev.discovery_objects o CROSS JOIN rockdev.discovery_feedback_policy p WHERE o.id=p_object_id AND o.initial_kind='CLIFF_TO_APRON'),
  finds AS (SELECT count(DISTINCT coalesce(review.object_id,link.object_id,obj.id,b.id))::int n
    FROM area a JOIN rockdev.boulders b ON public.ST_DWithin(b.location::public.geography,a.location::public.geography,a.radius)
    LEFT JOIN rockdev.discovery_reviewed_objects review ON review.place_id=b.id AND review.place_kind='BOULDER'
    LEFT JOIN rockdev.discovery_boulder_links link ON link.boulder_id=b.id
    LEFT JOIN rockdev.discovery_objects obj ON obj.boulder_id=b.id
    WHERE b.place_epoch=2 AND b.feature_kind='BOULDER' AND b.tombstoned_at IS NULL
      AND b.standalone_lifecycle<>'BUSTED' AND b.created_at>a.created_at)
  SELECT jsonb_build_object('radiusMetres',radius,'boulderCount',n,'scoreContribution',least(.2,n*.04)) FROM area,finds
$$;
CREATE FUNCTION rockdev.discovery_effective_candidate_read(p_object_ids uuid[] DEFAULT NULL)
RETURNS TABLE(id uuid,object_id uuid,job_id uuid,kind text,modality text,engine text,source_id text,source_sha256 text,
  location public.geometry,footprint public.geometry,created_at timestamptz,payload jsonb,score double precision,
  modalities text[],presence text,revision integer,geology jsonb,geological_gate jsonb,exclusion_reasons jsonb,excluded boolean)
LANGUAGE sql STABLE SECURITY INVOKER AS $$
WITH policy AS MATERIALIZED (SELECT policy FROM rockdev.discovery_feedback_policy WHERE singleton),
base AS MATERIALIZED (SELECT * FROM rockdev.discovery_candidate_base_read(p_object_ids)),
nearby_ids AS MATERIALIZED (
  SELECT DISTINCT n.object_id FROM base a CROSS JOIN policy p JOIN rockdev.discovery_candidates n
    ON ST_DWithin(n.location::geography,a.location::geography,greatest((p.policy->>'rockfallSpacingMetres')::float,(p.policy->>'rockfallDirectExclusionMetres')::float))
  WHERE a.kind='CLIFF_TO_APRON' AND n.kind IN ('BOULDER','CLIFF_TO_APRON')
), neighbors AS MATERIALIZED (
  SELECT * FROM rockdev.discovery_candidate_base_read(ARRAY(SELECT object_id FROM nearby_ids))
), decisions AS (
 SELECT a.*,CASE WHEN a.kind='CLIFF_TO_APRON' THEN
   CASE WHEN EXISTS(SELECT 1 FROM neighbors n WHERE n.kind='BOULDER' AND NOT n.excluded
     AND ST_DWithin(n.location::geography,a.location::geography,(p.policy->>'rockfallDirectExclusionMetres')::float)) THEN 'DIRECT_BOULDERS_NEARBY'
   WHEN EXISTS(SELECT 1 FROM neighbors n WHERE n.kind='CLIFF_TO_APRON' AND NOT n.excluded
     AND n.object_id<>a.object_id AND (n.score,n.object_id)>(a.score,a.object_id)
     AND ST_DWithin(n.location::geography,a.location::geography,(p.policy->>'rockfallSpacingMetres')::float)
     AND NOT EXISTS(SELECT 1 FROM neighbors d WHERE d.kind='BOULDER' AND NOT d.excluded
       AND ST_DWithin(d.location::geography,n.location::geography,(p.policy->>'rockfallDirectExclusionMetres')::float))) THEN 'ROCKFALL_AREA_NEARBY'
   END END suppression,
   CASE WHEN a.kind='CLIFF_TO_APRON' THEN rockdev.discovery_rockfall_feedback(a.object_id) END feedback
 FROM base a CROSS JOIN policy p
)
SELECT id,object_id,job_id,kind,modality,engine,source_id,source_sha256,location,footprint,created_at,payload,
  least(1,score+coalesce((feedback->>'scoreContribution')::float,0)),modalities,presence,revision,geology,geological_gate,
  exclusion_reasons||CASE WHEN suppression IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(suppression) END,
  excluded OR suppression IS NOT NULL FROM decisions
$$;
CREATE OR REPLACE VIEW rockdev.discovery_effective_candidates WITH (security_invoker=true) AS
SELECT id,object_id,job_id,kind,modality,engine,source_id,source_sha256,
  location::public.geometry(Point,4326),footprint::public.geometry(Polygon,4326),created_at,payload,score,
  modalities,presence,revision,geology,geological_gate,exclusion_reasons,excluded
FROM rockdev.discovery_effective_candidate_read(NULL);
REVOKE ALL ON FUNCTION rockdev.discovery_queue_use_feedback(),rockdev.discovery_wake_use_feedback(),
  rockdev.discovery_rockfall_feedback(uuid),rockdev.discovery_effective_candidate_read(uuid[]) FROM PUBLIC;
DO $$ DECLARE reader text; BEGIN
  FOREACH reader IN ARRAY ARRAY['rockdev_api','rockdev_map_pack_worker','rockdev_operator','rockdev_mergin_worker'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=reader) THEN
      EXECUTE format('GRANT SELECT ON rockdev.discovery_feedback_policy,rockdev.discovery_use_feedback TO %I',reader);
      EXECUTE format('GRANT EXECUTE ON FUNCTION rockdev.discovery_candidate_base_read(uuid[]),rockdev.discovery_effective_candidate_read(uuid[]),rockdev.discovery_rockfall_feedback(uuid) TO %I',reader);
    END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT UPDATE ON rockdev.discovery_feedback_policy,rockdev.discovery_use_feedback TO rockdev_api;
  END IF;
END $$;
