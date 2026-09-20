-- Small indexed fragments avoid decompressing a nationwide multipart polygon
-- for every 512 m cell. Original feature and dissolved snapshot remain intact.
CREATE TABLE rockdev.discovery_boundary_fragments (
  snapshot_id uuid NOT NULL REFERENCES rockdev.discovery_boundary_snapshots(id),ordinal integer NOT NULL,
  geometry public.geometry(Geometry,3763) NOT NULL,PRIMARY KEY(snapshot_id,ordinal)
);
CREATE INDEX discovery_boundary_fragments_geometry ON rockdev.discovery_boundary_fragments USING gist(geometry);
CREATE FUNCTION rockdev.boundary_snapshot_fragments() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 INSERT INTO rockdev.discovery_boundary_fragments(snapshot_id,ordinal,geometry)
  SELECT NEW.id,ordinality::int,geometry FROM public.ST_Subdivide(public.ST_Transform(NEW.geometry,3763),512) WITH ORDINALITY q(geometry,ordinality);
 RETURN NEW;
END $$;
CREATE TRIGGER boundary_snapshot_fragments AFTER INSERT ON rockdev.discovery_boundary_snapshots
  FOR EACH ROW EXECUTE FUNCTION rockdev.boundary_snapshot_fragments();
INSERT INTO rockdev.discovery_boundary_fragments
 SELECT s.id,ordinality::int,q.geometry FROM rockdev.discovery_boundary_snapshots s
 CROSS JOIN LATERAL public.ST_Subdivide(public.ST_Transform(s.geometry,3763),512) WITH ORDINALITY q(geometry,ordinality);
CREATE TRIGGER discovery_boundary_fragments_immutable BEFORE UPDATE OR DELETE ON rockdev.discovery_boundary_fragments
 FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER discovery_boundary_fragments_no_truncate BEFORE TRUNCATE ON rockdev.discovery_boundary_fragments
 FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
REVOKE ALL ON rockdev.discovery_boundary_fragments FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
 GRANT SELECT,INSERT ON rockdev.discovery_boundary_fragments TO rockdev_api;END IF;END $$;

CREATE OR REPLACE FUNCTION rockdev.scanning_evaluate(x integer,y integer,rules jsonb,revision_id bigint) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
DECLARE source_inputs jsonb:=(SELECT inputs FROM rockdev.scanning_plan_revisions WHERE revision=revision_id);
  facts jsonb:=(SELECT q.facts FROM rockdev.scanning_plan_grid q WHERE q.revision=revision_id AND q.cell_x=x AND q.cell_y=y);
  g public.geometry:=public.ST_Transform(public.ST_MakeEnvelope(x*512,y*512,(x+1)*512,(y+1)*512,3763),4326);
  rule jsonb; cond jsonb; answer boolean; answers boolean[]; matches boolean; score integer:=0;
  reasons jsonb:='[]'; unknown_rules jsonb:='[]'; matched_rules jsonb:='[]'; shape public.geometry;
  covered public.geometry; matching public.geometry; v double precision; expected text; latest record;
BEGIN
  FOR rule IN SELECT value FROM jsonb_array_elements(rules) WHERE (value->>'enabled')::boolean LOOP
    answers:='{}';
    FOR cond IN SELECT value FROM jsonb_array_elements(rule->'conditions') LOOP
      answer:=NULL;
      CASE cond->>'kind'
      WHEN 'BOUNDARY' THEN
        IF EXISTS(SELECT 1 FROM rockdev.discovery_boundary_snapshots WHERE id=(cond->>'snapshotId')::uuid) THEN
          answer:=EXISTS(SELECT 1 FROM rockdev.discovery_boundary_fragments b WHERE b.snapshot_id=(cond->>'snapshotId')::uuid
            AND b.geometry && public.ST_MakeEnvelope(x*512,y*512,(x+1)*512,(y+1)*512,3763)
            AND public.ST_Relate(b.geometry,public.ST_MakeEnvelope(x*512,y*512,(x+1)*512,(y+1)*512,3763),'T********'));
        END IF;
      WHEN 'AREA' THEN answer:=public.ST_Relate(g,public.ST_SetSRID(public.ST_GeomFromGeoJSON(cond->'geometry'),4326),'T********');
      WHEN 'ADMIN_AREA' THEN
        SELECT geometry INTO shape FROM rockdev.discovery_priority_regions WHERE id=(cond->>'snapshotId')::uuid;
        IF shape IS NOT NULL THEN answer:=public.ST_Relate(g,shape,'T********'); END IF;
      WHEN 'GEOLOGY' THEN
        -- Compare normalized unit attributes; display raster colours carry no material authority.
        WITH candidates AS MATERIALIZED (
          SELECT u.*, (s.metadata->>'scaleDenominator')::int scale FROM rockdev.geology_units u JOIN rockdev.geology_snapshots s USING(snapshot_id)
          WHERE u.snapshot_id IN (SELECT jsonb_array_elements_text(source_inputs->'geologySnapshotIds'))
            AND public.ST_Intersects(u.geometry,g) AND (s.metadata->>'scaleDenominator')~'^[0-9]+$' LIMIT 257
        ), finest AS (
          SELECT u.*,public.ST_Difference(public.ST_Intersection(u.geometry,g),coalesce((
            SELECT public.ST_UnaryUnion(public.ST_Collect(public.ST_Intersection(f.geometry,g))) FROM candidates f WHERE f.scale<u.scale
          ),public.ST_GeomFromText('POLYGON EMPTY',4326))) piece FROM candidates u
        ) SELECT public.ST_UnaryUnion(public.ST_Collect(piece)),public.ST_UnaryUnion(public.ST_Collect(piece) FILTER(WHERE
            CASE WHEN cond->>'field'='UNIT' THEN rockdev.normalize_search_text(coalesce(u.properties->'normalized'->>'unitName',u.properties->>'description',u.unit_id))
              LIKE '%'||rockdev.normalize_search_text(cond->>'value')||'%'
            ELSE EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(u.properties->'assessment'->'lithologies','[]')) l
              WHERE rockdev.normalize_search_text(l->>'id')=rockdev.normalize_search_text(cond->>'value')) OR
              rockdev.normalize_search_text(coalesce(u.properties->'normalized'->>'representativeLithology','')) LIKE '%'||rockdev.normalize_search_text(cond->>'value')||'%' END))
          INTO covered,matching FROM finest u WHERE (SELECT count(*) FROM candidates)<=256;
        IF covered IS NOT NULL THEN
          v:=coalesce(public.ST_Area(matching::public.geography),0)/greatest(public.ST_Area(g::public.geography),0.01)*100;
          IF v>=greatest((cond->>'minimumPercent')::float,0.000001) THEN answer:=true;
          ELSIF public.ST_Area(covered::public.geography)>=public.ST_Area(g::public.geography)*0.999 THEN answer:=false; END IF;
        END IF;
      WHEN 'DISTANCE' THEN
        IF cond->>'reference'='POINT' THEN answer:=public.ST_DWithin(g::public.geography,
          public.ST_SetSRID(public.ST_Point((cond->'point'->>0)::float,(cond->'point'->>1)::float),4326)::public.geography,(cond->>'metres')::float);
        ELSE answer:=EXISTS(SELECT 1 FROM rockdev.scanning_plan_points b WHERE b.revision=revision_id
          AND public.ST_DWithin(b.location::public.geography,g::public.geography,(cond->>'metres')::float)); END IF;
      WHEN 'DATA_READY' THEN answer:=EXISTS(SELECT 1 FROM rockdev.discovery_sources s WHERE s.manifest_sha256 IN (SELECT jsonb_array_elements_text(source_inputs->'sourceManifestSha256s')) AND public.ST_Intersects(s.geography,g))=(cond->>'value')::boolean;
      WHEN 'COVERAGE' THEN
        answer:=CASE cond->>'value' WHEN 'MISSING' THEN NOT coalesce((facts->>'published')::boolean,false)
          WHEN 'READY' THEN coalesce((facts->>'ready')::boolean,false)
          ELSE coalesce((facts->>'outdated')::boolean,false) END;
      WHEN 'TERRAIN' THEN
        v:=CASE WHEN cond->>'metric'='SLOPE' THEN (facts->>'slope')::float ELSE (facts->>'roughness')::float END;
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

