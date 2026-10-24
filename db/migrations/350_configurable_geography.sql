CREATE TABLE rockdev.geographic_regions(id text PRIMARY KEY CHECK(length(id) BETWEEN 1 AND 240),label text NOT NULL,area public.geometry(MultiPolygon,4326),crs text);
INSERT INTO rockdev.geographic_regions(id,label) VALUES('MAINLAND','Mainland Portugal'),('MADEIRA','Madeira'),('AZORES','Azores');
CREATE TABLE rockdev.geography_profiles(id text NOT NULL,revision text NOT NULL,sha256 text NOT NULL,body jsonb NOT NULL,working_area public.geometry(MultiPolygon,4326) CHECK(working_area IS NULL OR ST_IsValid(working_area)),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(id,revision));
CREATE TABLE rockdev.geography_active_profile(singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),profile_id text NOT NULL,revision text NOT NULL,FOREIGN KEY(profile_id,revision) REFERENCES rockdev.geography_profiles(id,revision));
CREATE TABLE rockdev.catalog_import_scope_status(source_id uuid NOT NULL,source_subject_id text NOT NULL,profile_revision text NOT NULL,status text NOT NULL CHECK(status IN ('INSIDE','OUTSIDE','UNLOCATED')),sequence bigint NOT NULL,updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(source_id,source_subject_id));
ALTER TABLE rockdev.catalog_import_state ADD COLUMN geography_revision text;
ALTER TABLE rockdev.geographic_search_entries DROP CONSTRAINT geographic_search_entries_territory_check;
ALTER TABLE rockdev.geographic_search_entries ADD CONSTRAINT geographic_search_entries_region FOREIGN KEY(territory) REFERENCES rockdev.geographic_regions(id);
ALTER TABLE rockdev.discovery_sources DROP CONSTRAINT discovery_sources_territory_check;
ALTER TABLE rockdev.discovery_sources ADD CONSTRAINT discovery_sources_region FOREIGN KEY(territory) REFERENCES rockdev.geographic_regions(id);
ALTER TABLE rockdev.discovery_jobs DROP CONSTRAINT discovery_jobs_territory_check;
ALTER TABLE rockdev.discovery_jobs ADD CONSTRAINT discovery_jobs_region FOREIGN KEY(territory) REFERENCES rockdev.geographic_regions(id);
ALTER TABLE rockdev.national_processing_control DROP CONSTRAINT national_processing_control_territory_check;
ALTER TABLE rockdev.national_processing_control ADD CONSTRAINT national_processing_control_region FOREIGN KEY(territory) REFERENCES rockdev.geographic_regions(id);
CREATE FUNCTION rockdev.configured_working_area() RETURNS public.geometry LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,rockdev,public AS $$
 SELECT p.working_area
 FROM rockdev.geography_active_profile a JOIN rockdev.geography_profiles p ON p.id=a.profile_id AND p.revision=a.revision WHERE a.singleton
$$;
CREATE FUNCTION rockdev.enforce_working_geography() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,rockdev,public AS $$
DECLARE shape public.geometry;old_shape public.geometry;area public.geometry;
BEGIN
 area:=rockdev.configured_working_area();IF area IS NULL THEN RETURN NEW;END IF;
 IF TG_TABLE_NAME='boulders' THEN shape:=NEW.location;IF TG_OP='UPDATE' THEN old_shape:=OLD.location;END IF;
 ELSIF TG_TABLE_NAME='development_place_containers' THEN shape:=NEW.label_point;IF TG_OP='UPDATE' THEN old_shape:=OLD.label_point;END IF;
 ELSE shape:=NEW.geography;IF TG_OP='UPDATE' THEN old_shape:=OLD.geography;END IF;END IF;
 IF shape IS NULL OR (TG_OP='UPDATE' AND shape IS NOT DISTINCT FROM old_shape) THEN RETURN NEW;END IF;
 IF (ST_Dimension(shape)=0 AND NOT ST_Covers(area,shape)) OR (ST_Dimension(shape)>0 AND NOT ST_Intersects(area,shape)) THEN
  RAISE EXCEPTION 'outside_working_coverage' USING ERRCODE='23514',CONSTRAINT='rockdev_working_geography';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER working_geography BEFORE INSERT OR UPDATE OF location ON rockdev.boulders FOR EACH ROW EXECUTE FUNCTION rockdev.enforce_working_geography();
CREATE TRIGGER working_geography BEFORE INSERT OR UPDATE OF label_point ON rockdev.development_place_containers FOR EACH ROW EXECUTE FUNCTION rockdev.enforce_working_geography();
CREATE TRIGGER working_geography BEFORE INSERT OR UPDATE OF geography ON rockdev.discovery_sources FOR EACH ROW EXECUTE FUNCTION rockdev.enforce_working_geography();
GRANT SELECT,INSERT,UPDATE ON rockdev.geographic_regions,rockdev.geography_active_profile,rockdev.catalog_import_scope_status TO rockdev_api;
GRANT SELECT,INSERT ON rockdev.geography_profiles TO rockdev_api;

CREATE TRIGGER geography_profiles_immutable BEFORE UPDATE OR DELETE ON rockdev.geography_profiles FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER geography_profiles_no_truncate BEFORE TRUNCATE ON rockdev.geography_profiles FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();

GRANT INSERT ON rockdev.national_processing_control TO rockdev_api;

GRANT EXECUTE ON FUNCTION rockdev.configured_working_area() TO rockdev_api;
