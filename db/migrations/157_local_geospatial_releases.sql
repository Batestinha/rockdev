-- Source releases are independent of scanning executions. Incomplete imports
-- cannot become boundary snapshots, and provisional cartas never enter geology_units.
CREATE TABLE rockdev.discovery_boundary_imports (
  id uuid PRIMARY KEY,dataset text NOT NULL,source_url text NOT NULL,required boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','IMPORTING','COMPLETE','FAILED','UNAVAILABLE')),
  expected_features integer CHECK(expected_features>=0),imported_features integer NOT NULL DEFAULT 0,
  reason text,diagnostics jsonb NOT NULL DEFAULT '[]',sha256 text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK(status<>'UNAVAILABLE' OR (reason IS NOT NULL AND jsonb_array_length(diagnostics)>0))
);
CREATE TABLE rockdev.discovery_boundary_pages (
  import_id uuid NOT NULL REFERENCES rockdev.discovery_boundary_imports(id),page_key text NOT NULL,
  source_url text NOT NULL,sha256 text NOT NULL,identifiers jsonb NOT NULL,feature_count integer NOT NULL,
  acquired_at timestamptz NOT NULL,PRIMARY KEY(import_id,page_key)
);
CREATE TABLE rockdev.discovery_boundary_features (
  import_id uuid NOT NULL REFERENCES rockdev.discovery_boundary_imports(id),feature_id text NOT NULL,
  properties jsonb NOT NULL,geometry public.geometry(MultiPolygon,4326) NOT NULL,
  PRIMARY KEY(import_id,feature_id),CHECK(public.ST_IsValid(geometry) AND NOT public.ST_IsEmpty(geometry))
);
CREATE INDEX discovery_boundary_features_geometry ON rockdev.discovery_boundary_features USING gist(geometry);
CREATE TABLE rockdev.discovery_boundary_snapshots (
  id uuid PRIMARY KEY REFERENCES rockdev.discovery_boundary_imports(id),dataset text NOT NULL,name text NOT NULL,
  sha256 text NOT NULL,feature_count integer NOT NULL CHECK(feature_count>0),metadata jsonb NOT NULL,
  geometry public.geometry(MultiPolygon,4326) NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK(public.ST_IsValid(geometry) AND NOT public.ST_IsEmpty(geometry))
);
CREATE INDEX discovery_boundary_snapshots_geometry ON rockdev.discovery_boundary_snapshots USING gist(geometry);
CREATE TABLE rockdev.lneg_carta_releases (
  id uuid PRIMARY KEY,manifest_sha256 text NOT NULL UNIQUE,manifest jsonb NOT NULL,
  status text NOT NULL CHECK(status IN ('DOCUMENTS','PROVISIONAL','VERIFIED')),
  ranking_allowed boolean NOT NULL DEFAULT false,exclusion_allowed boolean NOT NULL DEFAULT false,
  created_by uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK(NOT (ranking_allowed OR exclusion_allowed) OR status='VERIFIED')
);
CREATE TABLE rockdev.lneg_carta_sheets (
  release_id uuid NOT NULL REFERENCES rockdev.lneg_carta_releases(id),code text NOT NULL,edition text NOT NULL,
  metadata jsonb NOT NULL,legend jsonb NOT NULL,originals jsonb NOT NULL,tiles jsonb,
  geometry public.geometry(MultiPolygon,4326),alignment_error_metres double precision,
  PRIMARY KEY(release_id,code),CHECK(geometry IS NULL OR (public.ST_IsValid(geometry) AND NOT public.ST_IsEmpty(geometry)))
);
CREATE INDEX lneg_carta_sheets_geometry ON rockdev.lneg_carta_sheets USING gist(geometry);
CREATE TABLE rockdev.lneg_carta_regions (
  release_id uuid NOT NULL,code text NOT NULL,id text NOT NULL,symbol_id text,
  confidence text NOT NULL CHECK(confidence IN ('VERIFIED','PROVISIONAL','UNKNOWN','CONFLICT')),
  uncertainty_metres double precision NOT NULL CHECK(uncertainty_metres>=0),
  geometry public.geometry(MultiPolygon,4326) NOT NULL,properties jsonb NOT NULL,
  PRIMARY KEY(release_id,code,id),FOREIGN KEY(release_id,code) REFERENCES rockdev.lneg_carta_sheets(release_id,code),
  CHECK(public.ST_IsValid(geometry) AND NOT public.ST_IsEmpty(geometry))
);
CREATE INDEX lneg_carta_regions_geometry ON rockdev.lneg_carta_regions USING gist(geometry);
CREATE TABLE rockdev.lneg_carta_control (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),release_id uuid REFERENCES rockdev.lneg_carta_releases(id),
  revision bigint NOT NULL DEFAULT 0,activated_by uuid,activated_at timestamptz
);
INSERT INTO rockdev.lneg_carta_control(singleton) VALUES(true);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['discovery_boundary_pages','discovery_boundary_features','discovery_boundary_snapshots',
    'lneg_carta_releases','lneg_carta_sheets','lneg_carta_regions'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record()',t||'_immutable',t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record()',t||'_no_truncate',t);
    EXECUTE format('REVOKE ALL ON rockdev.%I FROM PUBLIC',t);
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
      EXECUTE format('GRANT SELECT,INSERT ON rockdev.%I TO rockdev_api',t);
    END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT,UPDATE ON rockdev.discovery_boundary_imports TO rockdev_api;
    GRANT SELECT,UPDATE ON rockdev.lneg_carta_control TO rockdev_api;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_map_pack_worker') THEN
    GRANT SELECT ON rockdev.lneg_carta_releases,rockdev.lneg_carta_sheets,rockdev.lneg_carta_regions,rockdev.lneg_carta_control TO rockdev_map_pack_worker;
  END IF;
END $$;
