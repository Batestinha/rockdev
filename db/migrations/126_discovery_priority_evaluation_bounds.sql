-- Cache shared download-area scores so choosing an area does not scan the
-- entire mainland score grid for each of its 1,549 acquisition areas.
CREATE TABLE rockdev.discovery_priority_acquisition_scores (
  revision bigint NOT NULL,cell_id uuid NOT NULL REFERENCES rockdev.national_acquisition_cells(id),decision jsonb NOT NULL,
  PRIMARY KEY(revision,cell_id)
);
CREATE INDEX discovery_acquisition_grid_lookup ON rockdev.national_acquisition_cells(cell_x,cell_y);
ALTER TABLE rockdev.discovery_priority_rule_sets ADD COLUMN inputs_key text;
ALTER TABLE rockdev.discovery_priority_control ADD COLUMN inputs_key text;
CREATE FUNCTION rockdev.discovery_priority_inputs(policy text) RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT md5(concat(policy,':',(SELECT string_agg(source_sha256,',' ORDER BY source_sha256) FROM rockdev.geology_snapshots WHERE active),':',
    (SELECT max(updated_at)::text FROM rockdev.boulders),':',(SELECT id::text FROM rockdev.dgt_reviewed_mainland_boundaries ORDER BY reviewed_at DESC,id LIMIT 1)))
$$;
CREATE OR REPLACE FUNCTION rockdev.discovery_acquisition_priority(a rockdev.national_acquisition_cells) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT coalesce((SELECT decision FROM rockdev.discovery_priority_acquisition_cells c WHERE c.acquisition_cell_id=a.id
    ORDER BY (decision->>'score')::int DESC,c.cell_x,c.cell_y LIMIT 1),
    (SELECT s.decision FROM rockdev.discovery_priority_acquisition_scores s JOIN rockdev.discovery_priority_control p
      ON s.revision=p.effective_revision WHERE s.cell_id=a.id),'{"score":0,"reasons":[],"revision":0,"frozen":false}'::jsonb)
$$;
CREATE FUNCTION rockdev.discovery_acquisition_request_at(a rockdev.national_acquisition_cells) RETURNS timestamptz
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT min(m.requested_at) FROM rockdev.discovery_manual_scan_cells m WHERE m.state IN ('WAITING_DATA','QUEUED','RUNNING')
    AND m.cell_x*512<(a.cell_x+1)*8000 AND (m.cell_x+1)*512>a.cell_x*8000
    AND m.cell_y*512<(a.cell_y+1)*8000 AND (m.cell_y+1)*512>a.cell_y*8000
$$;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
  GRANT SELECT,INSERT,UPDATE,DELETE ON rockdev.discovery_priority_acquisition_scores TO rockdev_api;
  GRANT EXECUTE ON FUNCTION rockdev.discovery_priority_inputs(text),rockdev.discovery_acquisition_request_at(rockdev.national_acquisition_cells) TO rockdev_api;
END IF;END $$;
REVOKE ALL ON FUNCTION rockdev.discovery_priority_inputs(text),rockdev.discovery_acquisition_request_at(rockdev.national_acquisition_cells) FROM PUBLIC;
CREATE OR REPLACE FUNCTION rockdev.discovery_priority_evaluate(x integer,y integer,rules jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
DECLARE g public.geometry:=public.ST_Transform(public.ST_MakeEnvelope(x*512,y*512,(x+1)*512,(y+1)*512,3763),4326);
  rule jsonb; cond jsonb; answer boolean; answers boolean[]; matches boolean; score integer:=0;
  reasons jsonb:='[]'; unknown_rules jsonb:='[]'; matched_rules jsonb:='[]'; shape public.geometry;
  covered public.geometry; matching public.geometry; v double precision; expected text; latest record;
BEGIN
  FOR rule IN SELECT value FROM jsonb_array_elements(rules) WHERE (value->>'enabled')::boolean LOOP
    answers:='{}';
    FOR cond IN SELECT value FROM jsonb_array_elements(rule->'conditions') ORDER BY CASE value->>'kind' WHEN 'AREA' THEN 0 WHEN 'ADMIN_AREA' THEN 0 WHEN 'DATA_READY' THEN 1 WHEN 'DISTANCE' THEN 2 ELSE 3 END LOOP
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
      EXIT WHEN (rule->>'match'='ALL' AND answer=false) OR (rule->>'match'='ANY' AND answer=true);
    END LOOP;
    matches:=CASE WHEN rule->>'match'='ANY' THEN CASE WHEN true=ANY(answers) THEN true WHEN array_position(answers,NULL) IS NOT NULL THEN NULL ELSE false END
      ELSE CASE WHEN false=ANY(answers) THEN false WHEN array_position(answers,NULL) IS NOT NULL THEN NULL ELSE true END END;
    IF matches THEN score:=score+(rule->>'adjustment')::integer;matched_rules:=matched_rules||jsonb_build_array(rule->>'id');
      reasons:=reasons||jsonb_build_array(concat(rule->>'name',' ',CASE WHEN (rule->>'adjustment')::integer>=0 THEN '+' ELSE '' END,rule->>'adjustment'));
    ELSIF matches IS NULL THEN unknown_rules:=unknown_rules||jsonb_build_array(rule->>'id'); END IF;
  END LOOP;
  RETURN jsonb_build_object('score',greatest(-100,least(100,score)),'reasons',reasons,'unknownRules',unknown_rules,'matchedRules',matched_rules);
END $$;
