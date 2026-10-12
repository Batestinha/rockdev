-- Additive readers precede policy activation. Completed masks and evidence stay immutable.
ALTER TABLE rockdev.discovery_exclusion_features DROP CONSTRAINT discovery_exclusion_features_kind_check;
ALTER TABLE rockdev.discovery_exclusion_features ADD CONSTRAINT discovery_exclusion_features_kind_check
  CHECK(kind IN ('BUILDING','PAVED_AREA','ROAD_SURFACE','ARTIFICIAL_STRUCTURE','SETTLEMENT','WATER'));
ALTER TABLE rockdev.geographic_import_exclusions DROP CONSTRAINT geographic_import_exclusions_kind_check;
ALTER TABLE rockdev.geographic_import_exclusions ADD CONSTRAINT geographic_import_exclusions_kind_check
  CHECK(kind IN ('BUILDING','PAVED_AREA','ROAD_SURFACE','ARTIFICIAL_STRUCTURE','SETTLEMENT','WATER'));
CREATE INDEX discovery_water_geometry_idx ON rockdev.discovery_exclusion_features USING gist(geometry) WHERE kind='WATER';
CREATE TABLE rockdev.discovery_water_snapshots (
  snapshot_id text PRIMARY KEY REFERENCES rockdev.geographic_search_snapshots(snapshot_id),
  source_sha256 text NOT NULL CHECK(source_sha256 ~ '^[a-f0-9]{64}$'),
  receipt jsonb NOT NULL CHECK((receipt->>'contract'='topomare.rockdev.osm-geographic-extraction.v6'
    AND receipt->'counts'->>'invalidWaterGeometry'='0' AND receipt->'counts' ? 'waterAreas') IS TRUE),
  territories text[] NOT NULL,verified_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.discovery_processing_policy (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  engine text NOT NULL DEFAULT 'LEGACY' CHECK(engine IN ('LEGACY','POINT_CLOUD_V1')),
  activated_at timestamptz,activation_receipt jsonb,
  CHECK(engine='LEGACY' OR (activated_at IS NOT NULL AND activation_receipt IS NOT NULL))
);
INSERT INTO rockdev.discovery_processing_policy(singleton) VALUES(true);
REVOKE ALL ON rockdev.discovery_water_snapshots,rockdev.discovery_processing_policy FROM PUBLIC;

-- Seven arguments identify a mandatory, frozen water snapshot; the six-argument
-- historical function remains available to historical work and readers.
CREATE FUNCTION rockdev.discovery_policy_mask(bounds jsonb,srid integer,halo double precision,snapshot_ids text[],settlement_id text,boundary_id uuid,water_id text)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $fn$
DECLARE base jsonb;core geometry;extent geometry;water geometry;combined geometry;prior geometry;land geometry;
  water_json jsonb;combined_json jsonb;territory text;offshore geometry;
BEGIN
  territory:=CASE srid WHEN 3763 THEN 'MAINLAND' WHEN 5014 THEN 'MADEIRA' ELSE 'AZORES' END;
  IF NOT EXISTS(SELECT 1 FROM rockdev.discovery_water_snapshots w JOIN rockdev.geographic_search_snapshots s USING(snapshot_id)
    WHERE w.snapshot_id=water_id AND territory=ANY(w.territories) AND s.coverage->>'state'='READY'
      AND w.source_sha256=s.source_sha256) THEN
    RAISE EXCEPTION 'WATER_SNAPSHOT_REQUIRED: import and verify water coverage before processing';
  END IF;
  base:=rockdev.discovery_policy_mask(bounds,srid,halo,snapshot_ids,settlement_id,boundary_id);
  core:=ST_MakeEnvelope((bounds->>0)::float,(bounds->>1)::float,(bounds->>2)::float,(bounds->>3)::float,srid);
  extent:=ST_Transform(ST_Expand(core,halo),4326);
  IF srid=3763 THEN
    SELECT ST_UnaryUnion(ST_Collect(ST_Intersection(f.geometry,core))) INTO land
      FROM rockdev.scanning_mainland_fragments f WHERE f.boundary_id=discovery_policy_mask.boundary_id AND f.geometry && core;
    IF land IS NOT NULL THEN core:=ST_CollectionExtract(ST_Intersection(core,land),3); END IF;
    IF NOT EXISTS(SELECT 1 FROM rockdev.dgt_reviewed_mainland_boundaries b WHERE b.id=boundary_id) THEN
      RAISE EXCEPTION 'MAINLAND_BOUNDARY_REQUIRED: verify the mainland boundary before point-cloud processing';
    END IF;
    SELECT ST_UnaryUnion(ST_Collect(ST_Intersection(f.geometry,ST_Transform(extent,srid)))) INTO land
      FROM rockdev.scanning_mainland_fragments f WHERE f.boundary_id=discovery_policy_mask.boundary_id AND f.geometry && ST_Transform(extent,srid);
    offshore:=ST_Difference(ST_Transform(extent,srid),coalesce(land,ST_GeomFromText('POLYGON EMPTY',srid)));
  END IF;
  SELECT ST_UnaryUnion(ST_Collect(ST_Intersection(ST_Transform(f.geometry,srid),ST_Transform(extent,srid)))) INTO water
    FROM rockdev.discovery_exclusion_features f WHERE f.snapshot_id=water_id AND f.kind='WATER'
      AND f.properties->>'verifiedFootprint'='true' AND ST_Intersects(f.geometry,extent);
  IF base ? 'geometry' THEN prior:=ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON(base->'geometry'),4326),srid);END IF;
  combined:=ST_CollectionExtract(ST_UnaryUnion(ST_Collect(ARRAY[prior,water,offshore])),3);
  IF water IS NOT NULL AND NOT ST_IsEmpty(water) THEN water_json:=ST_AsGeoJSON(ST_Transform(ST_Multi(ST_CollectionExtract(water,3)),4326),9)::jsonb;END IF;
  IF combined IS NOT NULL AND NOT ST_IsEmpty(combined) THEN combined_json:=ST_AsGeoJSON(ST_Transform(ST_Multi(combined),4326),9)::jsonb;END IF;
  RETURN (base-'geometry')||jsonb_strip_nulls(jsonb_build_object('version','mandatory-exclusion-v2','waterSnapshotId',water_id,
    'components',(base->'components')||jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('kind','WATER','geometry',water_json,
      'coreSquareMetres',coalesce(ST_Area(ST_Intersection(core,water)),0),'sourceIds',jsonb_build_array(water_id)))),
    'geometry',combined_json,'excludedCoreSquareMetres',least((base->>'coreSquareMetres')::float,coalesce(ST_Area(ST_Intersection(core,combined)),0)),
    'fullyExcluded',(base->>'fullyExcluded')::boolean OR coalesce(ST_Covers(combined,core),false)));
END $fn$;
REVOKE ALL ON FUNCTION rockdev.discovery_policy_mask(jsonb,integer,double precision,text[],text,uuid,text) FROM PUBLIC;
DO $$ DECLARE role_name text;BEGIN
  FOREACH role_name IN ARRAY ARRAY['rockdev_api','rockdev_operator'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('GRANT SELECT ON rockdev.discovery_water_snapshots,rockdev.discovery_processing_policy TO %I',role_name);
      EXECUTE format('GRANT EXECUTE ON FUNCTION rockdev.discovery_policy_mask(jsonb,integer,double precision,text[],text,uuid,text) TO %I',role_name);
    END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_operator') THEN
    GRANT INSERT ON rockdev.discovery_water_snapshots TO rockdev_operator;
    GRANT UPDATE ON rockdev.discovery_processing_policy TO rockdev_operator;
  END IF;
END $$;
