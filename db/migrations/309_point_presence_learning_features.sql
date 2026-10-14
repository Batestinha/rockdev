-- Optional or unobserved bases must not disable community learning. Keep v1
-- examples/models readable; never apply their weights to the new feature order.
ALTER TABLE rockdev.discovery_point_examples ADD COLUMN feature_schema text NOT NULL DEFAULT 'point-measurements-v1'
 CHECK(feature_schema IN('point-measurements-v1','point-measurements-v2'));
ALTER FUNCTION rockdev.discovery_point_features(jsonb) RENAME TO discovery_point_features_v1;
CREATE FUNCTION rockdev.discovery_point_features(payload jsonb) RETURNS double precision[]
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT CASE WHEN payload#>>'{measurementStatus,contract}'='topomare.rockdev.point-measurement-status.v2' THEN (
 WITH raw AS (SELECT ARRAY[
  (payload#>>'{metrics,heightMetres}')::float/10,(payload#>>'{metrics,faceSlopeDegrees}')::float/90,
  ln(1+(payload#>>'{pointEvidence,surfacePoints}')::float)/ln(10001),
  (payload#>>'{pointEvidence,facePoints}')::float/nullif((payload#>>'{pointEvidence,surfacePoints}')::float,0),
  (payload#>>'{metrics,prominenceMetres}')::float/10,(payload#>>'{pointEvidence,competingClassFraction}')::float,
  (payload#>>'{pointEvidence,multipleReturnFraction}')::float,(payload#>>'{pointEvidence,medianPlanarity}')::float,
  (payload#>>'{pointEvidence,medianScattering}')::float,(payload#>>'{pointEvidence,elongation}')::float/5] xs)
 SELECT CASE WHEN bool_and(x IS NOT NULL AND x>'-Infinity'::float AND x<'Infinity'::float)
  THEN array_agg(greatest(0,least(1,x)) ORDER BY n) END FROM raw,unnest(xs) WITH ORDINALITY t(x,n)
 ) ELSE rockdev.discovery_point_features_v1(payload) END
$$;
CREATE OR REPLACE FUNCTION rockdev.discovery_point_rank(payload jsonb,kind text,baseline double precision) RETURNS double precision
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 WITH active AS (SELECT m.model FROM rockdev.discovery_point_rank_active a
  JOIN rockdev.discovery_point_rank_models m ON m.sha256=a.model_sha256
  WHERE a.kind=$2 AND NOT a.invalidated AND coalesce(m.model->>'featureSchema','point-measurements-v1')=CASE
   WHEN $1#>>'{measurementStatus,contract}'='topomare.rockdev.point-measurement-status.v2' THEN 'point-measurements-v2' ELSE 'point-measurements-v1' END),
 features AS (SELECT rockdev.discovery_point_features($1) xs),
 value AS (SELECT (model->'weights'->>0)::float+sum(x*(model->'weights'->>n::int)::float) score
  FROM active,features,unnest(xs) WITH ORDINALITY t(x,n) WHERE xs IS NOT NULL GROUP BY model)
 SELECT coalesce((SELECT greatest(0,least(1,$3+.4*(1/(1+exp(-greatest(-30,least(30,score))))-.5))) FROM value),$3)
$$;
REVOKE ALL ON FUNCTION rockdev.discovery_point_features(jsonb) FROM PUBLIC;
DO $$ DECLARE role text; BEGIN
 FOREACH role IN ARRAY ARRAY['rockdev_api','rockdev_operator','rockdev_map_pack_worker','rockdev_mergin_worker'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role) THEN EXECUTE format('GRANT EXECUTE ON FUNCTION rockdev.discovery_point_features(jsonb),rockdev.discovery_point_features_v1(jsonb) TO %I',role);END IF;
 END LOOP;
END $$;
