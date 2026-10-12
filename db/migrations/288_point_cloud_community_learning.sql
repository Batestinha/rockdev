-- Ordinary place decisions supply partial point-cloud labels. No visit, view,
-- click, absent annotation or detector prediction is a presence decision.
CREATE TABLE rockdev.discovery_point_examples (
 id uuid PRIMARY KEY,object_id uuid NOT NULL REFERENCES rockdev.discovery_objects(id),
 observation_id uuid NOT NULL REFERENCES rockdev.discovery_observations(id),
 candidate_id uuid NOT NULL REFERENCES rockdev.discovery_candidates(id),
 source_sha256 text NOT NULL CHECK(source_sha256 ~ '^[a-f0-9]{64}$'),
 kind text NOT NULL CHECK(kind IN ('BOULDER','LOW_CLIFF')),presence boolean NOT NULL,
 spatial_group text NOT NULL,partition text NOT NULL CHECK(partition IN ('TRAIN','VALIDATION','TEST','BUFFER')),
 features double precision[] NOT NULL CHECK(array_length(features,1)=10 AND 0<=ALL(features) AND 1>=ALL(features)),
 baseline_score double precision NOT NULL CHECK(baseline_score BETWEEN 0 AND 1),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),UNIQUE(observation_id,candidate_id)
);
CREATE INDEX point_examples_object ON rockdev.discovery_point_examples(object_id,created_at DESC);
CREATE TABLE rockdev.discovery_point_rank_models (
 sha256 text PRIMARY KEY CHECK(sha256 ~ '^[a-f0-9]{64}$'),kind text NOT NULL CHECK(kind IN ('BOULDER','LOW_CLIFF')),
 snapshot_sha256 text NOT NULL CHECK(snapshot_sha256 ~ '^[a-f0-9]{64}$'),
 snapshot jsonb NOT NULL,model jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK(jsonb_array_length(model->'weights')=11 AND model->>'contract'='topomare.rockdev.point-community-ranker.v1')
);
CREATE INDEX point_rank_models_kind ON rockdev.discovery_point_rank_models(kind,created_at DESC);
CREATE TABLE rockdev.discovery_point_rank_dependencies (
 model_sha256 text NOT NULL REFERENCES rockdev.discovery_point_rank_models(sha256),
 object_id uuid NOT NULL REFERENCES rockdev.discovery_objects(id),observation_id uuid NOT NULL REFERENCES rockdev.discovery_observations(id),
 PRIMARY KEY(model_sha256,object_id)
);
CREATE INDEX point_rank_dependency_object ON rockdev.discovery_point_rank_dependencies(object_id);
CREATE TABLE rockdev.discovery_point_rank_active (
 kind text PRIMARY KEY CHECK(kind IN ('BOULDER','LOW_CLIFF')),model_sha256 text NOT NULL REFERENCES rockdev.discovery_point_rank_models(sha256),
 invalidated boolean NOT NULL DEFAULT false,activated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
DO $$ DECLARE name text; BEGIN
 FOREACH name IN ARRAY ARRAY['discovery_point_examples','discovery_point_rank_models','discovery_point_rank_dependencies'] LOOP
  EXECUTE format('CREATE TRIGGER point_record_immutable BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record()',name);
  EXECUTE format('CREATE TRIGGER point_record_no_truncate BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record()',name);
 END LOOP;
END $$;
CREATE FUNCTION rockdev.discovery_point_features(payload jsonb) RETURNS double precision[]
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 WITH raw AS (SELECT ARRAY[
  (payload#>>'{metrics,heightMetres}')::float/10,(payload#>>'{metrics,faceSlopeDegrees}')::float/90,
  (payload#>>'{metrics,baseP90SlopeDegrees}')::float/15,(payload#>>'{metrics,baseMaxStepMetres}')::float/.5,
  (payload#>>'{pointEvidence,supportedProfiles}')::float/12,(payload#>>'{pointEvidence,competingClassFraction}')::float,
  (payload#>>'{pointEvidence,multipleReturnFraction}')::float,(payload#>>'{pointEvidence,medianPlanarity}')::float,
  (payload#>>'{pointEvidence,medianScattering}')::float,(payload#>>'{pointEvidence,elongation}')::float/5] xs)
 SELECT CASE WHEN bool_and(x IS NOT NULL AND x>'-Infinity'::float AND x<'Infinity'::float)
  THEN array_agg(greatest(0,least(1,x)) ORDER BY n) END FROM raw,unnest(xs) WITH ORDINALITY t(x,n)
$$;
CREATE FUNCTION rockdev.discovery_point_rank(payload jsonb,kind text,baseline double precision) RETURNS double precision
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 WITH active AS (SELECT m.model FROM rockdev.discovery_point_rank_active a
  JOIN rockdev.discovery_point_rank_models m ON m.sha256=a.model_sha256
  WHERE a.kind=$2 AND NOT a.invalidated),features AS (SELECT rockdev.discovery_point_features($1) xs),
 value AS (SELECT (model->'weights'->>0)::float+sum(x*(model->'weights'->>n::int)::float) score
  FROM active,features,unnest(xs) WITH ORDINALITY t(x,n) WHERE xs IS NOT NULL GROUP BY model)
 SELECT coalesce((SELECT greatest(0,least(1,$3+.4*(1/(1+exp(-greatest(-30,least(30,score))))-.5))) FROM value),$3)
$$;
CREATE FUNCTION rockdev.discovery_point_feedback_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:point-community-learning',0));
 UPDATE rockdev.discovery_point_rank_active a SET invalidated=true
 WHERE EXISTS(SELECT 1 FROM rockdev.discovery_point_rank_dependencies d
  WHERE d.model_sha256=a.model_sha256 AND d.object_id=NEW.object_id AND d.observation_id<>NEW.id);
 RETURN NEW;
END $$;
CREATE TRIGGER point_feedback_changed AFTER INSERT ON rockdev.discovery_observations
 FOR EACH ROW EXECUTE FUNCTION rockdev.discovery_point_feedback_changed();
CREATE TRIGGER point_place_geometry_changed AFTER INSERT ON rockdev.discovery_boulder_changes
 FOR EACH ROW EXECUTE FUNCTION rockdev.discovery_point_feedback_changed();
CREATE FUNCTION rockdev.discovery_point_source_arrived() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.engine='POINT_CLOUD_V1' THEN
  UPDATE rockdev.discovery_use_feedback SET state='QUEUED',updated_at=clock_timestamp() WHERE object_id=NEW.object_id;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER point_source_arrived AFTER INSERT ON rockdev.discovery_candidates
 FOR EACH ROW EXECUTE FUNCTION rockdev.discovery_point_source_arrived();

ALTER FUNCTION rockdev.discovery_effective_candidate_read(uuid[]) RENAME TO discovery_effective_candidate_read_before_point_learning;
CREATE FUNCTION rockdev.discovery_effective_candidate_read(p_object_ids uuid[] DEFAULT NULL)
RETURNS TABLE(id uuid,object_id uuid,job_id uuid,kind text,modality text,engine text,source_id text,source_sha256 text,
 location public.geometry,footprint public.geometry,created_at timestamptz,payload jsonb,score double precision,
 modalities text[],presence text,revision integer,geology jsonb,geological_gate jsonb,exclusion_reasons jsonb,excluded boolean)
LANGUAGE sql STABLE SECURITY INVOKER SET jit=off AS $$
 SELECT c.id,c.object_id,c.job_id,c.kind,c.modality,c.engine,c.source_id,c.source_sha256,c.location,c.footprint,c.created_at,c.payload,
  CASE WHEN c.engine='POINT_CLOUD_V1' THEN rockdev.discovery_point_rank(c.payload,c.kind,c.score) ELSE c.score END,
  c.modalities,c.presence,c.revision,c.geology,c.geological_gate,c.exclusion_reasons,c.excluded
 FROM rockdev.discovery_effective_candidate_read_before_point_learning(p_object_ids) c
$$;
CREATE OR REPLACE VIEW rockdev.discovery_effective_candidates WITH (security_invoker=true) AS
 SELECT id,object_id,job_id,kind,modality,engine,source_id,source_sha256,
 location::public.geometry(Point,4326),footprint::public.geometry(Polygon,4326),created_at,payload,score,
 modalities,presence,revision,geology,geological_gate,exclusion_reasons,excluded
 FROM rockdev.discovery_effective_candidate_read(NULL);
REVOKE ALL ON rockdev.discovery_point_examples,rockdev.discovery_point_rank_models,rockdev.discovery_point_rank_dependencies,
 rockdev.discovery_point_rank_active FROM PUBLIC;
REVOKE ALL ON FUNCTION rockdev.discovery_point_features(jsonb),rockdev.discovery_point_rank(jsonb,text,double precision),
 rockdev.discovery_point_feedback_changed(),rockdev.discovery_point_source_arrived(),rockdev.discovery_effective_candidate_read(uuid[]) FROM PUBLIC;
DO $$ DECLARE reader text; BEGIN
 FOREACH reader IN ARRAY ARRAY['rockdev_api','rockdev_map_pack_worker','rockdev_operator','rockdev_mergin_worker'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=reader) THEN
   EXECUTE format('GRANT SELECT ON rockdev.discovery_point_examples,rockdev.discovery_point_rank_models,rockdev.discovery_point_rank_dependencies,rockdev.discovery_point_rank_active TO %I',reader);
   EXECUTE format('GRANT EXECUTE ON FUNCTION rockdev.discovery_point_features(jsonb),rockdev.discovery_point_rank(jsonb,text,double precision),rockdev.discovery_effective_candidate_read(uuid[]),rockdev.discovery_effective_candidate_read_before_point_learning(uuid[]) TO %I',reader);
  END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
  GRANT INSERT ON rockdev.discovery_point_examples,rockdev.discovery_point_rank_models,rockdev.discovery_point_rank_dependencies TO rockdev_api;
  GRANT SELECT,INSERT,UPDATE ON rockdev.discovery_point_rank_active TO rockdev_api;
 END IF;
END $$;
