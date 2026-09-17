ALTER TABLE rockdev.discovery_jobs DROP CONSTRAINT discovery_jobs_kind_check;
ALTER TABLE rockdev.discovery_jobs ADD CONSTRAINT discovery_jobs_kind_check
  CHECK(kind IN ('SCAN','TRAIN','EVALUATE','REGISTER_SOURCE','PUBLISH_MAP_LAYERS','REFRESH_PRIORITIES'));

CREATE TABLE rockdev.discovery_priority_rule_sets (
  revision bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,request_id uuid NOT NULL UNIQUE,
  request_sha256 text NOT NULL,rules jsonb NOT NULL,actor_user_id uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.discovery_priority_control (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),current_revision bigint NOT NULL DEFAULT 0,
  effective_revision bigint NOT NULL DEFAULT 0,seed_boundary_id uuid
);
INSERT INTO rockdev.discovery_priority_control(singleton) VALUES(true);
CREATE TABLE rockdev.discovery_priority_regions (
  id uuid PRIMARY KEY,name text NOT NULL,source text NOT NULL,sha256 text NOT NULL,
  geometry public.geometry(MultiPolygon,4326) NOT NULL,actor_user_id uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK(public.ST_IsValid(geometry) AND NOT public.ST_IsEmpty(geometry))
);
CREATE INDEX discovery_priority_region_geometry ON rockdev.discovery_priority_regions USING gist(geometry);
CREATE TABLE rockdev.discovery_priority_grid (
  cell_x integer NOT NULL,cell_y integer NOT NULL,geometry public.geometry(Polygon,4326) NOT NULL,
  PRIMARY KEY(cell_x,cell_y)
);
CREATE INDEX discovery_priority_grid_geometry ON rockdev.discovery_priority_grid USING gist(geometry);
CREATE TABLE rockdev.discovery_priority_scores (
  revision bigint NOT NULL,cell_x integer NOT NULL,cell_y integer NOT NULL,score integer NOT NULL,
  reasons jsonb NOT NULL,unknown_rules jsonb NOT NULL,matched_rules jsonb NOT NULL,evaluated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(revision,cell_x,cell_y)
);
CREATE INDEX discovery_priority_scores_order ON rockdev.discovery_priority_scores(revision,score DESC,cell_x,cell_y);
CREATE TABLE rockdev.discovery_priority_job_decisions (
  job_id uuid PRIMARY KEY REFERENCES rockdev.discovery_jobs(id),decision jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.discovery_priority_acquisition_cells (
  acquisition_cell_id uuid NOT NULL REFERENCES rockdev.national_acquisition_cells(id),cell_x integer NOT NULL,cell_y integer NOT NULL,
  decision jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(acquisition_cell_id,cell_x,cell_y)
);
CREATE TABLE rockdev.discovery_priority_terrain_facts (
  scan_job_id uuid PRIMARY KEY REFERENCES rockdev.discovery_jobs(id),source_sha256 text NOT NULL,cell_x integer NOT NULL,cell_y integer NOT NULL,
  mean_slope_degrees double precision NOT NULL CHECK(mean_slope_degrees BETWEEN 0 AND 90),
  roughness_metres double precision NOT NULL CHECK(roughness_metres>=0),valid_pixels bigint NOT NULL CHECK(valid_pixels>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX discovery_priority_terrain_cell ON rockdev.discovery_priority_terrain_facts(cell_x,cell_y,created_at DESC);

-- Rules have three-valued conditions. Unknown measurements never act as a veto.
CREATE FUNCTION rockdev.discovery_priority_evaluate(x integer,y integer,rules jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
DECLARE g public.geometry:=public.ST_Transform(public.ST_MakeEnvelope(x*512,y*512,(x+1)*512,(y+1)*512,3763),4326);
  rule jsonb; cond jsonb; answer boolean; answers boolean[]; matches boolean; score integer:=0;
  reasons jsonb:='[]'; unknown_rules jsonb:='[]'; matched_rules jsonb:='[]'; shape public.geometry;
  covered public.geometry; matching public.geometry; v double precision; expected text; latest record;
BEGIN
  FOR rule IN SELECT value FROM jsonb_array_elements(rules) WHERE (value->>'enabled')::boolean LOOP
    answers:='{}';
    FOR cond IN SELECT value FROM jsonb_array_elements(rule->'conditions') LOOP
      answer:=NULL;
      CASE cond->>'kind'
      WHEN 'AREA' THEN answer:=public.ST_Relate(g,public.ST_SetSRID(public.ST_GeomFromGeoJSON(cond->'geometry'),4326),'T********');
      WHEN 'ADMIN_AREA' THEN
        SELECT geometry INTO shape FROM rockdev.discovery_priority_regions WHERE id=(cond->>'snapshotId')::uuid;
        IF shape IS NOT NULL THEN answer:=public.ST_Relate(g,shape,'T********'); END IF;
      WHEN 'GEOLOGY' THEN
        -- Compare normalized unit attributes; display raster colours carry no material authority.
        SELECT public.ST_UnaryUnion(public.ST_Collect(public.ST_Intersection(u.geometry,g))),
          public.ST_UnaryUnion(public.ST_Collect(public.ST_Intersection(u.geometry,g)) FILTER(WHERE
            CASE WHEN cond->>'field'='UNIT' THEN rockdev.normalize_search_text(coalesce(u.properties->'normalized'->>'unitName',u.properties->>'description',u.unit_id))
              LIKE '%'||rockdev.normalize_search_text(cond->>'value')||'%'
            ELSE EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(u.properties->'assessment'->'lithologies','[]')) l
              WHERE rockdev.normalize_search_text(l->>'id')=rockdev.normalize_search_text(cond->>'value')) OR
              rockdev.normalize_search_text(coalesce(u.properties->'normalized'->>'representativeLithology','')) LIKE '%'||rockdev.normalize_search_text(cond->>'value')||'%' END))
          INTO covered,matching FROM rockdev.geology_units u JOIN rockdev.geology_snapshots s USING(snapshot_id)
          WHERE s.active AND public.ST_Intersects(u.geometry,g) AND (s.metadata->>'scaleDenominator') IS NOT NULL;
        IF covered IS NOT NULL THEN
          v:=coalesce(public.ST_Area(matching::public.geography),0)/greatest(public.ST_Area(g::public.geography),0.01)*100;
          IF v>=greatest((cond->>'minimumPercent')::float,0.000001) THEN answer:=true;
          ELSIF public.ST_Area(covered::public.geography)>=public.ST_Area(g::public.geography)*0.999 THEN answer:=false; END IF;
        END IF;
      WHEN 'DISTANCE' THEN
        IF cond->>'reference'='POINT' THEN answer:=public.ST_DWithin(g::public.geography,
          public.ST_SetSRID(public.ST_Point((cond->'point'->>0)::float,(cond->'point'->>1)::float),4326)::public.geography,(cond->>'metres')::float);
        ELSE answer:=EXISTS(SELECT 1 FROM rockdev.boulders b WHERE b.tombstoned_at IS NULL
          AND public.ST_DWithin(b.location::public.geography,g::public.geography,(cond->>'metres')::float)); END IF;
      WHEN 'DATA_READY' THEN answer:=EXISTS(SELECT 1 FROM rockdev.discovery_sources s WHERE s.territory='MAINLAND' AND public.ST_Intersects(s.geography,g))=(cond->>'value')::boolean;
      WHEN 'COVERAGE' THEN
        SELECT * INTO latest FROM rockdev.discovery_cell_work(x,y) ORDER BY queued_at DESC LIMIT 1;
        IF cond->>'value'='MISSING' THEN answer:=NOT EXISTS(SELECT 1 FROM rockdev.discovery_map_publications p
          WHERE p.native_crs=3763 AND p.cell_x=x AND p.cell_y=y AND p.valid_core_pixels>0);
        ELSIF cond->>'value'='READY' THEN answer:=rockdev.discovery_cell_status(x,y)->>'state'='READY';
        ELSE answer:=EXISTS(SELECT 1 FROM rockdev.discovery_cell_work(x,y) j WHERE j.state IN ('QUEUED','RUNNING'))
          AND EXISTS(SELECT 1 FROM rockdev.discovery_map_publications p WHERE p.native_crs=3763 AND p.cell_x=x AND p.cell_y=y);
        END IF;
      WHEN 'TERRAIN' THEN
        SELECT CASE WHEN cond->>'metric'='SLOPE' THEN mean_slope_degrees ELSE roughness_metres END INTO v
          FROM rockdev.discovery_priority_terrain_facts WHERE cell_x=x AND cell_y=y ORDER BY created_at DESC LIMIT 1;
        IF v IS NOT NULL THEN answer:=v BETWEEN (cond->>'minimum')::float AND (cond->>'maximum')::float; END IF;
      ELSE answer:=NULL;
      END CASE;
      answers:=array_append(answers,answer);
    END LOOP;
    matches:=CASE WHEN rule->>'match'='ANY' THEN CASE WHEN true=ANY(answers) THEN true WHEN array_position(answers,NULL) IS NOT NULL THEN NULL ELSE false END
      ELSE CASE WHEN false=ANY(answers) THEN false WHEN array_position(answers,NULL) IS NOT NULL THEN NULL ELSE true END END;
    IF matches THEN score:=score+(rule->>'adjustment')::integer;matched_rules:=matched_rules||jsonb_build_array(rule->>'id');
      reasons:=reasons||jsonb_build_array(concat(rule->>'name',' ',CASE WHEN (rule->>'adjustment')::integer>=0 THEN '+' ELSE '' END,rule->>'adjustment'));
    ELSIF matches IS NULL THEN unknown_rules:=unknown_rules||jsonb_build_array(rule->>'id'); END IF;
  END LOOP;
  RETURN jsonb_build_object('score',greatest(-100,least(100,score)),'reasons',reasons,'unknownRules',unknown_rules,'matchedRules',matched_rules);
END $$;

CREATE FUNCTION rockdev.discovery_acquisition_priority(a rockdev.national_acquisition_cells) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT coalesce((SELECT decision FROM rockdev.discovery_priority_acquisition_cells c WHERE c.acquisition_cell_id=a.id
    ORDER BY (decision->>'score')::int DESC,c.cell_x,c.cell_y LIMIT 1),
    (SELECT jsonb_build_object('score',s.score,'reasons',s.reasons,'revision',s.revision,'frozen',false)
      FROM rockdev.discovery_priority_scores s JOIN rockdev.discovery_priority_control p ON s.revision=p.effective_revision
      WHERE s.cell_x*512<(a.cell_x+1)*8000 AND (s.cell_x+1)*512>a.cell_x*8000
        AND s.cell_y*512<(a.cell_y+1)*8000 AND (s.cell_y+1)*512>a.cell_y*8000
      ORDER BY s.score DESC,s.cell_x,s.cell_y LIMIT 1),'{"score":0,"reasons":[],"revision":0,"frozen":false}'::jsonb)
$$;
CREATE FUNCTION rockdev.discovery_job_priority(j rockdev.discovery_jobs) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE decision jsonb; requested timestamptz; parent rockdev.discovery_jobs; core jsonb; x integer; y integer;
BEGIN
  requested:=rockdev.discovery_job_request_at(j);
  IF requested IS NOT NULL THEN RETURN jsonb_build_object('source','MANUAL','score',100,'reasons',jsonb_build_array('Manually selected'),'requestedAt',requested,'frozen',true); END IF;
  SELECT d.decision INTO decision FROM rockdev.discovery_priority_job_decisions d WHERE d.job_id=j.id;
  IF decision IS NULL AND j.kind='PUBLISH_MAP_LAYERS' THEN
    SELECT * INTO parent FROM rockdev.discovery_jobs WHERE id=(j.payload->>'scanJobId')::uuid;
    RETURN rockdev.discovery_job_priority(parent);
  END IF;
  IF decision IS NULL AND j.kind='REGISTER_SOURCE' THEN
    SELECT rockdev.discovery_acquisition_priority(a) INTO decision FROM rockdev.national_acquisition_cells a WHERE a.id::text=j.payload->>'cellId';
  ELSIF decision IS NULL AND j.kind='SCAN' THEN
    core:=coalesce(j.payload->'terrain',j.payload->'imagery');x:=floor((core->'cell'->'bounds'->>0)::float/512);y:=floor((core->'cell'->'bounds'->>1)::float/512);
    SELECT c.decision INTO decision FROM rockdev.discovery_priority_acquisition_cells c
      JOIN rockdev.discovery_source_acquisitions a ON a.cell_id=c.acquisition_cell_id
      WHERE a.manifest_sha256=core->>'sourceManifestSha256' AND c.cell_x=x AND c.cell_y=y LIMIT 1;
    IF decision IS NULL THEN SELECT jsonb_build_object('score',s.score,'reasons',s.reasons,'revision',s.revision,'frozen',false)
      INTO decision FROM rockdev.discovery_priority_scores s JOIN rockdev.discovery_priority_control p ON s.revision=p.effective_revision
      WHERE s.cell_x=x AND s.cell_y=y; END IF;
  END IF;
  RETURN jsonb_build_object('source',CASE WHEN coalesce((decision->>'score')::int,0)<>0 OR jsonb_array_length(coalesce(decision->'reasons','[]'))>0 THEN 'RULES' ELSE 'AUTOMATIC' END,
    'score',coalesce((decision->>'score')::int,0),'reasons',coalesce(decision->'reasons','[]'),'requestedAt',NULL,'frozen',coalesce((decision->>'frozen')::boolean,false));
END $$;

-- This is only a tie-breaker among eligible jobs at the same effective priority.
-- It never holds a worker for a dependency, retry deadline or incompatible checkpoint.
CREATE FUNCTION rockdev.discovery_finish_rank(j rockdev.discovery_jobs,worker_image text) RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT CASE WHEN j.kind='PUBLISH_MAP_LAYERS' THEN 3
    WHEN j.kind='SCAN' AND j.checkpoint IS NOT NULL AND EXISTS(SELECT 1 FROM rockdev.discovery_receipts r
      WHERE r.job_id=j.id AND r.receipt->'checkpoint'=j.checkpoint AND r.receipt->>'imageDigest'=worker_image) THEN 2
    WHEN j.kind='SCAN' AND EXISTS(SELECT 1 FROM rockdev.discovery_jobs s
      JOIN rockdev.discovery_scan_footprints f ON f.job_id=s.id
      WHERE s.id<>j.id AND s.kind='SCAN' AND s.state='COMPLETED' AND s.territory=j.territory
        AND coalesce(s.payload->'terrain',s.payload->'imagery')->'cell'->'bounds' =
          coalesce(j.payload->'terrain',j.payload->'imagery')->'cell'->'bounds') THEN 1
    ELSE 0 END
$$;

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['discovery_priority_rule_sets','discovery_priority_regions','discovery_priority_job_decisions','discovery_priority_acquisition_cells','discovery_priority_terrain_facts'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record()',t||'_immutable',t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record()',t||'_no_truncate',t);
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT ON rockdev.discovery_priority_rule_sets,rockdev.discovery_priority_regions,rockdev.discovery_priority_job_decisions,
      rockdev.discovery_priority_acquisition_cells,rockdev.discovery_priority_terrain_facts TO rockdev_api;
    GRANT SELECT,INSERT,UPDATE,DELETE ON rockdev.discovery_priority_grid,rockdev.discovery_priority_scores TO rockdev_api;
    GRANT SELECT,UPDATE ON rockdev.discovery_priority_control TO rockdev_api;
    GRANT USAGE,SELECT ON SEQUENCE rockdev.discovery_priority_rule_sets_revision_seq TO rockdev_api;
    GRANT EXECUTE ON FUNCTION rockdev.discovery_priority_evaluate(integer,integer,jsonb),rockdev.discovery_acquisition_priority(rockdev.national_acquisition_cells),
      rockdev.discovery_job_priority(rockdev.discovery_jobs),rockdev.discovery_finish_rank(rockdev.discovery_jobs,text) TO rockdev_api;
  END IF;
END $$;
REVOKE ALL ON FUNCTION rockdev.discovery_priority_evaluate(integer,integer,jsonb),rockdev.discovery_acquisition_priority(rockdev.national_acquisition_cells),
  rockdev.discovery_job_priority(rockdev.discovery_jobs),rockdev.discovery_finish_rank(rockdev.discovery_jobs,text) FROM PUBLIC;
