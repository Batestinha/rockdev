-- Boulders people find inside a search area raise that area's ranking.
-- Polygon areas count boulders covered by their footprint (holes excluded);
-- legacy rockfall points keep their configured radius. One definition serves
-- scoring, candidate detail and saved search areas.
UPDATE rockdev.discovery_feedback_policy
SET policy=jsonb_build_object('areaFindIncrement',0.04,'areaFindCap',0.2)||policy,revision=revision+1,updated_at=clock_timestamp()
WHERE singleton AND NOT policy ? 'areaFindIncrement';

CREATE FUNCTION rockdev.discovery_area_found_boulders(p_area public.geometry,p_since timestamptz)
RETURNS integer LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT count(DISTINCT b.id)::int FROM rockdev.boulders b
  WHERE b.place_epoch=2 AND b.location IS NOT NULL AND public.ST_Covers(p_area,b.location) AND b.feature_kind='BOULDER'
    AND b.tombstoned_at IS NULL AND b.standalone_lifecycle NOT IN ('BUSTED','ARCHIVED')
    AND NOT rockdev.product_place_is_quarantined(NULL,b.id) AND b.created_at>p_since
$$;

-- The geometry that counts for an area object: its stored footprint, or the
-- configured radius around a legacy rockfall point.
CREATE FUNCTION rockdev.discovery_area_find_geometry(p_kind text,p_location public.geometry,p_footprint public.geometry)
RETURNS TABLE(basis text,radius_metres double precision,area public.geometry) LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT CASE WHEN p_kind='CLIFF_TO_APRON' THEN 'RADIUS' ELSE 'FOOTPRINT' END,
    CASE WHEN p_kind='CLIFF_TO_APRON' THEN (p.policy->>'rockfallFeedbackRadiusMetres')::double precision END,
    CASE WHEN p_kind='CLIFF_TO_APRON'
      THEN public.ST_Buffer(p_location::public.geography,(p.policy->>'rockfallFeedbackRadiusMetres')::double precision)::public.geometry
      ELSE p_footprint END
  FROM rockdev.discovery_feedback_policy p WHERE p.singleton
$$;

CREATE FUNCTION rockdev.discovery_area_feedback(p_object_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  WITH area AS (
    SELECT o.created_at,c.kind,c.location,c.footprint FROM rockdev.discovery_objects o
    JOIN LATERAL(SELECT * FROM rockdev.discovery_candidates c WHERE c.object_id=o.id AND rockdev.discovery_area_type(c.kind,c.payload) IS NOT NULL
      ORDER BY c.created_at DESC,c.id DESC LIMIT 1) c ON true WHERE o.id=p_object_id
  ), counted AS (
    SELECT g.basis,g.radius_metres,rockdev.discovery_area_found_boulders(g.area,a.created_at) n
    FROM area a CROSS JOIN LATERAL rockdev.discovery_area_find_geometry(a.kind,a.location,a.footprint) g
  )
  SELECT jsonb_strip_nulls(jsonb_build_object('geometryBasis',basis,'radiusMetres',radius_metres,'boulderCount',n,
    'scoreContribution',least((p.policy->>'areaFindCap')::double precision,n*(p.policy->>'areaFindIncrement')::double precision)))
  FROM counted CROSS JOIN rockdev.discovery_feedback_policy p WHERE p.singleton
$$;

-- Legacy rockfall shape, kept for contract 9 and earlier.
CREATE OR REPLACE FUNCTION rockdev.discovery_rockfall_feedback(p_object_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT jsonb_build_object('radiusMetres',(f->>'radiusMetres')::double precision,'boulderCount',(f->>'boulderCount')::int,
    'scoreContribution',(f->>'scoreContribution')::double precision)
  FROM rockdev.discovery_area_feedback(p_object_id) f
  WHERE EXISTS(SELECT 1 FROM rockdev.discovery_objects WHERE id=p_object_id AND initial_kind='CLIFF_TO_APRON')
$$;

-- Saved search areas keep counting the boulders found inside them.
CREATE FUNCTION rockdev.search_area_found_boulders(p_place_id uuid) RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT rockdev.discovery_area_found_boulders(c.footprint,c.created_at) FROM rockdev.development_place_containers c
  WHERE c.id=p_place_id AND c.kind='SEARCH_AREA' AND c.tombstoned_at IS NULL
$$;

-- Replace the 152 rockfall-only find CTE. The settlement and point-ranking
-- wrappers above this function are unchanged.
CREATE OR REPLACE FUNCTION rockdev.discovery_effective_candidate_read_prior(p_object_ids uuid[] DEFAULT NULL)
RETURNS TABLE(id uuid,object_id uuid,job_id uuid,kind text,modality text,engine text,source_id text,source_sha256 text,
  location public.geometry,footprint public.geometry,created_at timestamptz,payload jsonb,score double precision,
  modalities text[],presence text,revision integer,geology jsonb,geological_gate jsonb,exclusion_reasons jsonb,excluded boolean)
LANGUAGE sql STABLE SECURITY INVOKER SET jit=off AS $read$
WITH policy AS MATERIALIZED (
  SELECT (policy->>'areaFindIncrement')::double precision increment,(policy->>'areaFindCap')::double precision cap
  FROM rockdev.discovery_feedback_policy WHERE singleton LIMIT 1
), base AS MATERIALIZED (SELECT * FROM rockdev.discovery_candidate_base_read(p_object_ids))
SELECT base.id,base.object_id,base.job_id,base.kind,base.modality,base.engine,base.source_id,base.source_sha256,
  base.location,base.footprint,base.created_at,base.payload,
  least(1,base.score+least(policy.cap,coalesce(finds.n,0)*policy.increment)),base.modalities,base.presence,base.revision,
  base.geology,base.geological_gate,base.exclusion_reasons,base.excluded
FROM base CROSS JOIN policy
LEFT JOIN LATERAL(
  SELECT rockdev.discovery_area_found_boulders(g.area,o.created_at) n
  FROM rockdev.discovery_objects o CROSS JOIN LATERAL rockdev.discovery_area_find_geometry(base.kind,base.location,base.footprint) g
  WHERE o.id=base.object_id AND base.payload ? 'areaType'
) finds ON true;
$read$;

REVOKE ALL ON FUNCTION rockdev.discovery_area_found_boulders(public.geometry,timestamptz),
  rockdev.discovery_area_find_geometry(text,public.geometry,public.geometry),rockdev.discovery_area_feedback(uuid),
  rockdev.search_area_found_boulders(uuid) FROM PUBLIC;
DO $$ DECLARE reader text; BEGIN
  FOREACH reader IN ARRAY ARRAY['rockdev_api','rockdev_map_pack_worker','rockdev_operator','rockdev_mergin_worker'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=reader) THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION rockdev.discovery_area_found_boulders(public.geometry,timestamptz),rockdev.discovery_area_find_geometry(text,public.geometry,public.geometry),rockdev.discovery_area_feedback(uuid),rockdev.search_area_found_boulders(uuid) TO %I',reader);
    END IF;
  END LOOP;
END $$;
