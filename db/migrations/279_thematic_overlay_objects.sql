-- Source polygons remain authoritative. Display parts may be simplified and
-- clipped; scan requests always resolve the retained source feature instead.
ALTER TABLE rockdev.scanning_source_features ALTER COLUMN geometry
  TYPE public.geometry(Geometry,4326) USING geometry;
ALTER TABLE rockdev.scanning_source_features ADD CONSTRAINT scanning_source_geometry_type
  CHECK(GeometryType(geometry) IN ('POLYGON','MULTIPOLYGON','POINT'));

CREATE TABLE rockdev.overlay_sources (
  source_id uuid PRIMARY KEY REFERENCES rockdev.scanning_source_packages(id),
  definition jsonb NOT NULL CHECK(jsonb_typeof(definition)='object'),
  manifest_version integer NOT NULL CHECK(manifest_version>0),
  publication_allowed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.overlay_feature_parts (
  snapshot_id uuid NOT NULL,feature_key text NOT NULL,part integer NOT NULL,
  geometry public.geometry(Geometry,3857) NOT NULL,
  PRIMARY KEY(snapshot_id,feature_key,part),
  FOREIGN KEY(snapshot_id,feature_key) REFERENCES rockdev.scanning_source_features(snapshot_id,feature_key)
);
CREATE INDEX overlay_parts_geometry ON rockdev.overlay_feature_parts USING gist(geometry);

-- A worker restart uses a new claim token and ignores its predecessor's staged
-- pages. The final immutable feature table is populated only on completion.
CREATE TABLE rockdev.scanning_source_staged_features (
  snapshot_id uuid NOT NULL REFERENCES rockdev.scanning_source_snapshots(id),
  claim_token uuid NOT NULL,feature_key text NOT NULL,ordinal integer NOT NULL,packet jsonb NOT NULL,
  PRIMARY KEY(snapshot_id,claim_token,feature_key),UNIQUE(snapshot_id,claim_token,ordinal)
);
CREATE TABLE rockdev.scanning_selection_objects (
  selection_id uuid NOT NULL REFERENCES rockdev.scanning_selections(id),
  reference_sha256 text NOT NULL CHECK(reference_sha256~'^[a-f0-9]{64}$'),
  reference jsonb NOT NULL,name text NOT NULL,geometry_sha256 text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(selection_id,reference_sha256)
);
CREATE TRIGGER scanning_selection_objects_immutable BEFORE UPDATE OR DELETE ON rockdev.scanning_selection_objects
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER scanning_selection_objects_no_truncate BEFORE TRUNCATE ON rockdev.scanning_selection_objects
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER overlay_parts_immutable BEFORE UPDATE OR DELETE ON rockdev.overlay_feature_parts
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER overlay_parts_no_truncate BEFORE TRUNCATE ON rockdev.overlay_feature_parts
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();

CREATE FUNCTION rockdev.overlay_search_text(value text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path=pg_catalog AS $$
  SELECT translate(lower(value),'áàâãäåéèêëíìîïóòôõöúùûüçñ','aaaaaaeeeeiiiiooooouuuucn')
$$;
REVOKE ALL ON FUNCTION rockdev.overlay_search_text(text) FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
  GRANT SELECT,INSERT,UPDATE ON rockdev.overlay_sources TO rockdev_api;
  GRANT SELECT,INSERT ON rockdev.overlay_feature_parts,rockdev.scanning_selection_objects TO rockdev_api;
  GRANT SELECT,INSERT,DELETE ON rockdev.scanning_source_staged_features TO rockdev_api;
  GRANT EXECUTE ON FUNCTION rockdev.overlay_search_text(text) TO rockdev_api;
END IF;END $$;
