-- Printed maps are display evidence. OGC lithology alone chooses geological context.
CREATE TABLE rockdev.lneg_raster_releases (
  id uuid PRIMARY KEY,revision bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  manifest_sha256 text NOT NULL UNIQUE CHECK(manifest_sha256 ~ '^[a-f0-9]{64}$'),
  manifest jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.lneg_raster_maps (
  release_id uuid NOT NULL REFERENCES rockdev.lneg_raster_releases(id),id text NOT NULL,
  scale_denominator integer NOT NULL CHECK(scale_denominator IN (50000,200000,1000000)),
  metadata jsonb NOT NULL,originals jsonb NOT NULL,printed_legends jsonb NOT NULL,tiles jsonb NOT NULL,
  footprint public.geometry(MultiPolygon,4326) NOT NULL,alignment_error_metres double precision NOT NULL,
  PRIMARY KEY(release_id,id),CHECK(public.ST_IsValid(footprint) AND NOT public.ST_IsEmpty(footprint)),
  CHECK(alignment_error_metres>=0 AND alignment_error_metres<=500)
);
CREATE INDEX lneg_raster_maps_footprint ON rockdev.lneg_raster_maps USING gist(footprint);
CREATE TABLE rockdev.lneg_raster_control (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  release_id uuid REFERENCES rockdev.lneg_raster_releases(id),activated_at timestamptz
);
INSERT INTO rockdev.lneg_raster_control(singleton) VALUES(true);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['lneg_raster_releases','lneg_raster_maps'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record()',t||'_immutable',t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record()',t||'_no_truncate',t);
    EXECUTE format('REVOKE ALL ON rockdev.%I FROM PUBLIC',t);
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
      EXECUTE format('GRANT SELECT,INSERT ON rockdev.%I TO rockdev_api',t);
    END IF;
  END LOOP;
  REVOKE ALL ON rockdev.lneg_raster_control FROM PUBLIC;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,UPDATE ON rockdev.lneg_raster_control TO rockdev_api;
    GRANT USAGE,SELECT ON SEQUENCE rockdev.lneg_raster_releases_revision_seq TO rockdev_api;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_map_pack_worker') THEN
    GRANT SELECT ON rockdev.lneg_raster_releases,rockdev.lneg_raster_maps,rockdev.lneg_raster_control TO rockdev_map_pack_worker;
  END IF;
END $$;
-- Already applied plans hold immutable snapshots; new scans cannot choose local carta units.
UPDATE rockdev.geology_snapshots SET active=false WHERE source_id='local-carta-qualified' AND active;
