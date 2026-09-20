-- Transform retained geometry once. Indexed fragments keep cell compilation
-- bounded without introducing artificial contacts at fragment boundaries.
CREATE TABLE rockdev.scanning_geology_fragments (
 snapshot_id text NOT NULL,unit_id text NOT NULL,ordinal integer NOT NULL,
 geometry public.geometry(Geometry,3763) NOT NULL,
 PRIMARY KEY(snapshot_id,unit_id,ordinal),FOREIGN KEY(snapshot_id,unit_id) REFERENCES rockdev.geology_units(snapshot_id,unit_id)
);
CREATE INDEX scanning_geology_fragments_location ON rockdev.scanning_geology_fragments USING gist(geometry);
CREATE TABLE rockdev.scanning_mainland_fragments (
 boundary_id uuid NOT NULL REFERENCES rockdev.dgt_reviewed_mainland_boundaries(id),ordinal integer NOT NULL,
 geometry public.geometry(Geometry,3763) NOT NULL,PRIMARY KEY(boundary_id,ordinal)
);
CREATE INDEX scanning_mainland_fragments_location ON rockdev.scanning_mainland_fragments USING gist(geometry);
CREATE FUNCTION rockdev.scanning_cache_native_geology() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 INSERT INTO rockdev.scanning_geology_fragments
 SELECT NEW.snapshot_id,NEW.unit_id,ordinality::int,g FROM public.ST_Subdivide(public.ST_Transform(NEW.geometry,3763),512) WITH ORDINALITY p(g,ordinality);
 RETURN NEW;
END $$;
CREATE FUNCTION rockdev.scanning_cache_native_mainland() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 INSERT INTO rockdev.scanning_mainland_fragments
 SELECT NEW.id,ordinality::int,g FROM public.ST_Subdivide(public.ST_Transform(NEW.boundary,3763),512) WITH ORDINALITY p(g,ordinality);
 RETURN NEW;
END $$;
CREATE TRIGGER scanning_cache_native_geology AFTER INSERT ON rockdev.geology_units FOR EACH ROW EXECUTE FUNCTION rockdev.scanning_cache_native_geology();
CREATE TRIGGER scanning_cache_native_mainland AFTER INSERT ON rockdev.dgt_reviewed_mainland_boundaries FOR EACH ROW EXECUTE FUNCTION rockdev.scanning_cache_native_mainland();
INSERT INTO rockdev.scanning_geology_fragments
 SELECT u.snapshot_id,u.unit_id,ordinality::int,g FROM rockdev.geology_units u
 CROSS JOIN LATERAL public.ST_Subdivide(public.ST_Transform(u.geometry,3763),512) WITH ORDINALITY p(g,ordinality);
INSERT INTO rockdev.scanning_mainland_fragments
 SELECT b.id,ordinality::int,g FROM rockdev.dgt_reviewed_mainland_boundaries b
 CROSS JOIN LATERAL public.ST_Subdivide(public.ST_Transform(b.boundary,3763),512) WITH ORDINALITY p(g,ordinality);
DO $$ DECLARE t text;BEGIN
 FOREACH t IN ARRAY ARRAY['scanning_geology_fragments','scanning_mainland_fragments'] LOOP
  EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record()',t||'_immutable',t);
  EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record()',t||'_no_truncate',t);
  EXECUTE format('REVOKE ALL ON rockdev.%I FROM PUBLIC',t);
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN EXECUTE format('GRANT SELECT ON rockdev.%I TO rockdev_api',t);END IF;
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION rockdev.scanning_cache_native_geology(),rockdev.scanning_cache_native_mainland() FROM PUBLIC;

CREATE OR REPLACE FUNCTION rockdev.discovery_policy_mask(
  bounds jsonb,srid integer,halo double precision,snapshot_ids text[],settlement_id text,boundary_id uuid
) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $fn$
DECLARE core public.geometry;land public.geometry;extent public.geometry;extent_wgs public.geometry;guard_extent public.geometry;guard_wgs public.geometry;contact_margin float;
  urban public.geometry;geology public.geometry;combined public.geometry;core_area float;excluded_area float;
  units integer;diagnostics jsonb:='[]';urban_json jsonb;geology_json jsonb;combined_json jsonb;
BEGIN
  IF srid NOT IN (3763,5014,5015,5016) OR halo<0 OR halo>2048 THEN RAISE EXCEPTION 'invalid mask bounds'; END IF;
  core:=ST_MakeEnvelope((bounds->>0)::float,(bounds->>1)::float,(bounds->>2)::float,(bounds->>3)::float,srid);
  extent:=ST_Expand(core,halo);extent_wgs:=ST_Transform(extent,4326);
  IF srid=3763 THEN
    SELECT ST_UnaryUnion(ST_Collect(ST_Intersection(f.geometry,core))) INTO land FROM rockdev.scanning_mainland_fragments f
      WHERE f.boundary_id=discovery_policy_mask.boundary_id AND f.geometry && core;
    IF land IS NULL AND EXISTS(SELECT 1 FROM rockdev.dgt_reviewed_mainland_boundaries WHERE id=boundary_id) THEN land:=ST_GeomFromText('POLYGON EMPTY',3763);END IF;
    IF land IS NULL THEN diagnostics:=diagnostics||'"MAINLAND_BOUNDARY_UNRESOLVED"'::jsonb;
    ELSE core:=ST_CollectionExtract(ST_Intersection(core,land),3); END IF;
  END IF;
  SELECT ST_UnaryUnion(ST_Collect(ST_Intersection(ST_Transform(f.geometry,srid),extent))) INTO urban
    FROM rockdev.discovery_exclusion_features f WHERE f.snapshot_id=settlement_id AND f.kind='SETTLEMENT'
    AND f.properties->>'verifiedFootprint'='true' AND ST_Intersects(f.geometry,extent_wgs);
  SELECT coalesce(max(greatest(25,(metadata->>'scaleDenominator')::float/2000,coalesce((metadata->>'maximumUncertaintyMetres')::float,0))
    +greatest(0,coalesce((metadata->>'alignmentErrorMetres')::float,0))+greatest(0,coalesce((metadata->>'extractionErrorMetres')::float,0))),25)
    INTO contact_margin FROM rockdev.geology_snapshots WHERE snapshot_id=ANY(snapshot_ids) AND metadata->>'scaleDenominator' ~ '^[0-9]+$';
  guard_extent:=ST_Expand(extent,contact_margin+1);guard_wgs:=ST_Transform(guard_extent,4326);
  WITH identities AS MATERIALIZED (
    SELECT DISTINCT f.snapshot_id,f.unit_id FROM rockdev.scanning_geology_fragments f
      WHERE srid=3763 AND f.snapshot_id=ANY(snapshot_ids) AND f.geometry && guard_extent AND ST_Intersects(f.geometry,guard_extent)
    UNION ALL SELECT u.snapshot_id,u.unit_id FROM rockdev.geology_units u
      WHERE srid<>3763 AND u.snapshot_id=ANY(snapshot_ids) AND ST_Intersects(u.geometry,guard_wgs)
    LIMIT 257
  ), bounded AS MATERIALIZED (
    SELECT u.snapshot_id,u.unit_id,u.properties,s.metadata,CASE WHEN srid=3763 THEN (
      SELECT ST_UnaryUnion(ST_Collect(ST_Intersection(f.geometry,guard_extent))) FROM rockdev.scanning_geology_fragments f
      WHERE f.snapshot_id=u.snapshot_id AND f.unit_id=u.unit_id AND f.geometry && guard_extent
    ) ELSE ST_Intersection(ST_Transform(u.geometry,srid),guard_extent) END geometry,
      (s.metadata->>'scaleDenominator')::integer scale,
      rockdev.discovery_unsuitable_map_context(u.properties) unsuitable,
      rockdev.normalize_search_text(u.properties->'normalized'->>'unitName') signature
    FROM identities i JOIN rockdev.geology_units u USING(snapshot_id,unit_id) JOIN rockdev.geology_snapshots s USING(snapshot_id)
    WHERE s.snapshot_id=ANY(snapshot_ids) AND s.metadata->>'scaleDenominator' ~ '^[0-9]+$'
      AND (s.metadata->>'scaleDenominator')::integer>0
      AND s.metadata->>'exclusionAllowed' IS DISTINCT FROM 'false'
      ORDER BY u.snapshot_id,u.unit_id LIMIT 257
  ), safe AS (
    SELECT ST_Buffer(ST_Difference(a.geometry,coalesce((
      SELECT ST_UnaryUnion(ST_Collect(b.geometry)) FROM bounded b
      WHERE (b.scale<a.scale OR (b.scale=a.scale AND (NOT b.unsuitable OR b.signature IS DISTINCT FROM a.signature)))
        AND ST_Intersects(a.geometry,b.geometry)
    ),ST_GeomFromText('POLYGON EMPTY',srid))),
      -(greatest(25,a.scale/2000.0,coalesce((a.properties->>'uncertaintyMetres')::float,0))+greatest(0,coalesce((a.metadata->>'alignmentErrorMetres')::float,0))
        +greatest(0,coalesce((a.metadata->>'extractionErrorMetres')::float,0)))) geometry
    FROM bounded a WHERE a.unsuitable AND (SELECT count(*) FROM identities)<=256
  ) SELECT (SELECT count(*) FROM identities),ST_UnaryUnion(ST_Collect(ST_Intersection(geometry,extent))) INTO units,geology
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


