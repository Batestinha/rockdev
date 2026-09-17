-- Immutable derived map products, independently scheduled from prediction work.
ALTER TABLE rockdev.discovery_jobs DROP CONSTRAINT discovery_jobs_kind_check;
ALTER TABLE rockdev.discovery_jobs ADD CONSTRAINT discovery_jobs_kind_check
  CHECK(kind IN ('SCAN','TRAIN','EVALUATE','REGISTER_SOURCE','PUBLISH_MAP_LAYERS'));

CREATE TABLE rockdev.discovery_map_publications (
  revision bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_id uuid NOT NULL UNIQUE REFERENCES rockdev.discovery_jobs(id),
  scan_job_id uuid NOT NULL REFERENCES rockdev.discovery_jobs(id),
  source_sha256 text NOT NULL REFERENCES rockdev.discovery_sources(manifest_sha256),
  modality text NOT NULL CHECK(modality IN ('LIDAR','VISUAL')),
  native_crs integer NOT NULL CHECK(native_crs IN (3763,5014,5015,5016)),
  cell_x integer NOT NULL, cell_y integer NOT NULL,
  native_resolution double precision NOT NULL CHECK(native_resolution>0),
  valid_core_pixels bigint NOT NULL CHECK(valid_core_pixels>=0),
  total_core_pixels bigint NOT NULL CHECK(total_core_pixels>0 AND valid_core_pixels<=total_core_pixels),
  geography geometry(MultiPolygon,4326) NOT NULL,
  receipt jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK(ST_IsValid(geography) AND NOT ST_IsEmpty(geography))
);
CREATE INDEX discovery_map_publication_location ON rockdev.discovery_map_publications USING gist(geography);
CREATE INDEX discovery_map_publication_cell ON rockdev.discovery_map_publications(native_crs,cell_x,cell_y,modality,revision DESC);
CREATE INDEX discovery_map_publication_source ON rockdev.discovery_map_publications(source_sha256,revision DESC);
CREATE UNIQUE INDEX discovery_map_job_input ON rockdev.discovery_jobs((payload->>'scanJobId'),(payload->'raster'->>'sha256'))
  WHERE kind='PUBLISH_MAP_LAYERS';
CREATE TRIGGER discovery_map_publication_immutable BEFORE UPDATE OR DELETE ON rockdev.discovery_map_publications
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER discovery_map_publication_no_truncate BEFORE TRUNCATE ON rockdev.discovery_map_publications
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT ON rockdev.discovery_map_publications TO rockdev_api;
    GRANT USAGE,SELECT ON SEQUENCE rockdev.discovery_map_publications_revision_seq TO rockdev_api;
  END IF;
END $$;
