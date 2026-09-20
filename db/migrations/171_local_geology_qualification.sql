-- Ranking and exclusion are qualified independently. Frozen plans retain their prior snapshots.
-- Caller supplies frozen source IDs. Buffering uses metres in the native CRS;
-- clipping happens after contact protection, never before.
CREATE OR REPLACE FUNCTION rockdev.discovery_policy_mask(
  bounds jsonb,srid integer,halo double precision,snapshot_ids text[],settlement_id text,boundary_id uuid
) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $fn$
DECLARE core public.geometry;land public.geometry;extent public.geometry;extent_wgs public.geometry;
  urban public.geometry;geology public.geometry;combined public.geometry;core_area float;excluded_area float;
  units integer;diagnostics jsonb:='[]';urban_json jsonb;geology_json jsonb;combined_json jsonb;
BEGIN
  IF srid NOT IN (3763,5014,5015,5016) OR halo<0 OR halo>2048 THEN RAISE EXCEPTION 'invalid mask bounds'; END IF;
  core:=ST_MakeEnvelope((bounds->>0)::float,(bounds->>1)::float,(bounds->>2)::float,(bounds->>3)::float,srid);
  extent:=ST_Expand(core,halo);extent_wgs:=ST_Transform(extent,4326);
  IF srid=3763 THEN
    SELECT ST_Transform(boundary,srid) INTO land FROM rockdev.dgt_reviewed_mainland_boundaries WHERE id=boundary_id;
    IF land IS NULL THEN diagnostics:=diagnostics||'"MAINLAND_BOUNDARY_UNRESOLVED"'::jsonb;
    ELSE core:=ST_CollectionExtract(ST_Intersection(core,land),3); END IF;
  END IF;
  SELECT ST_UnaryUnion(ST_Collect(ST_Intersection(ST_Transform(f.geometry,srid),extent))) INTO urban
    FROM rockdev.discovery_exclusion_features f WHERE f.snapshot_id=settlement_id AND f.kind='SETTLEMENT'
    AND f.properties->>'verifiedFootprint'='true' AND ST_Intersects(f.geometry,extent_wgs);
  WITH bounded AS MATERIALIZED (
    SELECT u.snapshot_id,u.unit_id,u.properties,s.metadata,ST_Transform(u.geometry,srid) geometry,
      (s.metadata->>'scaleDenominator')::integer scale,
      rockdev.discovery_unsuitable_map_context(u.properties) unsuitable,
      rockdev.normalize_search_text(u.properties->'normalized'->>'unitName') signature
    FROM rockdev.geology_units u JOIN rockdev.geology_snapshots s USING(snapshot_id)
    WHERE s.snapshot_id=ANY(snapshot_ids) AND s.metadata->>'scaleDenominator' ~ '^[0-9]+$'
      AND (s.metadata->>'scaleDenominator')::integer>0
      AND s.metadata->>'exclusionAllowed' IS DISTINCT FROM 'false'
      AND ST_Intersects(u.geometry,extent_wgs) ORDER BY u.snapshot_id,u.unit_id LIMIT 257
  ), safe AS (
    SELECT ST_Buffer(ST_Difference(a.geometry,coalesce((
      SELECT ST_UnaryUnion(ST_Collect(b.geometry)) FROM bounded b
      WHERE (b.scale<a.scale OR (b.scale=a.scale AND (NOT b.unsuitable OR b.signature IS DISTINCT FROM a.signature)))
        AND ST_Intersects(a.geometry,b.geometry)
    ),ST_GeomFromText('POLYGON EMPTY',srid))),
      -(greatest(25,a.scale/2000.0,coalesce((a.properties->>'uncertaintyMetres')::float,0))+greatest(0,coalesce((a.metadata->>'alignmentErrorMetres')::float,0))
        +greatest(0,coalesce((a.metadata->>'extractionErrorMetres')::float,0)))) geometry
    FROM bounded a WHERE a.unsuitable AND (SELECT count(*) FROM bounded)<=256
  ) SELECT (SELECT count(*) FROM bounded),ST_UnaryUnion(ST_Collect(ST_Intersection(geometry,extent))) INTO units,geology
    FROM safe WHERE NOT ST_IsEmpty(geometry);
  IF units>256 THEN diagnostics:=diagnostics||'"GEOLOGY_MASK_BUDGET_EXHAUSTED"'::jsonb;END IF;
  IF cardinality(snapshot_ids)=0 THEN diagnostics:=diagnostics||'"QUALIFIED_GEOLOGY_UNRESOLVED"'::jsonb;END IF;
  combined:=ST_CollectionExtract(ST_UnaryUnion(ST_Collect(urban,geology)),3);
  core_area:=ST_Area(core);excluded_area:=coalesce(ST_Area(ST_Intersection(core,combined)),0);
  IF urban IS NOT NULL AND NOT ST_IsEmpty(urban) THEN urban_json:=ST_AsGeoJSON(ST_Transform(ST_Multi(ST_CollectionExtract(urban,3)),4326),9)::jsonb;END IF;
  IF geology IS NOT NULL AND NOT ST_IsEmpty(geology) THEN geology_json:=ST_AsGeoJSON(ST_Transform(ST_Multi(ST_CollectionExtract(geology,3)),4326),9)::jsonb;END IF;
  IF combined IS NOT NULL AND NOT ST_IsEmpty(combined) THEN combined_json:=ST_AsGeoJSON(ST_Transform(ST_Multi(combined),4326),9)::jsonb;END IF;
  RETURN jsonb_strip_nulls(jsonb_build_object('version','partial-exclusion-v1',
    'geologySnapshotIds',to_jsonb(snapshot_ids),
    'components',jsonb_build_array(
      jsonb_build_object('kind','URBAN','geometry',urban_json,'coreSquareMetres',coalesce(ST_Area(ST_Intersection(core,urban)),0),
        'sourceIds',CASE WHEN settlement_id IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(settlement_id) END),
      jsonb_build_object('kind','GEOLOGY','geometry',geology_json,'coreSquareMetres',coalesce(ST_Area(ST_Intersection(core,geology)),0),'sourceIds',to_jsonb(snapshot_ids))),
    'geometry',combined_json,'coreSquareMetres',core_area,'excludedCoreSquareMetres',least(core_area,excluded_area),
    'fullyExcluded',core_area=0 OR (combined IS NOT NULL AND ST_Covers(combined,core)),
    'diagnostics',diagnostics))||jsonb_build_object('settlementSnapshotId',settlement_id);
END $fn$;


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
          WHERE u.snapshot_id IN (SELECT jsonb_array_elements_text(coalesce(source_inputs->'geologyRankingSnapshotIds',source_inputs->'geologySnapshotIds')))
            AND s.metadata->>'rankingAllowed' IS DISTINCT FROM 'false'
            AND public.ST_Intersects(u.geometry,g) AND (s.metadata->>'scaleDenominator')~'^[0-9]+$' LIMIT 257
        ), finest AS (
          SELECT u.*,public.ST_Difference(public.ST_Intersection(u.geometry,g),coalesce((
            SELECT public.ST_UnaryUnion(public.ST_Collect(public.ST_Intersection(f.geometry,g))) FROM candidates f WHERE f.scale<u.scale
          ),public.ST_GeomFromText('POLYGON EMPTY',4326))) piece FROM candidates u
        ) SELECT public.ST_UnaryUnion(public.ST_Collect(piece) FILTER(WHERE coalesce(u.properties->>'localConfidence','VERIFIED')='VERIFIED')),public.ST_UnaryUnion(public.ST_Collect(piece) FILTER(WHERE coalesce(u.properties->>'localConfidence','VERIFIED')='VERIFIED' AND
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


-- Fragments can only be produced by the snapshot insertion trigger.
ALTER FUNCTION rockdev.boundary_snapshot_fragments() SECURITY DEFINER;
REVOKE ALL ON FUNCTION rockdev.boundary_snapshot_fragments() FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
 REVOKE INSERT ON rockdev.discovery_boundary_fragments FROM rockdev_api;
END IF;END $$;
