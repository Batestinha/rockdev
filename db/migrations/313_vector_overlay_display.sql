-- Display geometry is an immutable derivation, never an inspection/scan source.
CREATE TABLE rockdev.overlay_display_releases (
  id uuid PRIMARY KEY,layer_id uuid NOT NULL,fingerprint text NOT NULL UNIQUE CHECK(fingerprint~'^[a-f0-9]{64}$'),
  processing_version integer NOT NULL CHECK(processing_version=1),
  descriptor jsonb NOT NULL,source_bindings jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.overlay_display_parts (
  release_id uuid NOT NULL REFERENCES rockdev.overlay_display_releases(id),
  part bigint GENERATED ALWAYS AS IDENTITY,zoom_band smallint NOT NULL CHECK(zoom_band IN (0,5,8,11,14,18)),
  category text NOT NULL,rock_type_ids text[] NOT NULL DEFAULT '{}',mixed boolean NOT NULL DEFAULT false,
  kind text NOT NULL CHECK(kind IN ('fill','boundary','line','point')),
  geometry public.geometry(Geometry,3857) NOT NULL,
  PRIMARY KEY(release_id,zoom_band,part)
);
CREATE INDEX overlay_display_parts_spatial ON rockdev.overlay_display_parts USING gist(geometry);
CREATE TABLE rockdev.overlay_display_activation (
  layer_id uuid PRIMARY KEY,release_id uuid REFERENCES rockdev.overlay_display_releases(id),failure text,attempted_at timestamptz
);
-- Staging is scoped to one transaction/release and deleted before commit.
-- A view avoids granting API sessions CREATE/TEMP privileges on the database.
CREATE TABLE rockdev.overlay_display_staging (
  release_id uuid NOT NULL DEFAULT current_setting('rockdev.display_build')::uuid REFERENCES rockdev.overlay_display_releases(id),
  category text NOT NULL,rock_type_ids text[] NOT NULL,scale integer NOT NULL,kind text NOT NULL,
  geometry public.geometry(Geometry,3857) NOT NULL
);
CREATE INDEX overlay_display_staging_spatial ON rockdev.overlay_display_staging USING gist(geometry);
CREATE INDEX overlay_display_staging_release ON rockdev.overlay_display_staging(release_id);
CREATE VIEW rockdev.overlay_display_build_input AS
  SELECT category,rock_type_ids,scale,kind,geometry FROM rockdev.overlay_display_staging
  WHERE release_id=current_setting('rockdev.display_build',true)::uuid WITH LOCAL CHECK OPTION;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['overlay_display_releases','overlay_display_parts'] LOOP
    EXECUTE format('CREATE TRIGGER immutable_record BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record()',t);
    EXECUTE format('CREATE TRIGGER immutable_truncate BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record()',t);
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT ON rockdev.overlay_display_releases,rockdev.overlay_display_parts TO rockdev_api;
    GRANT SELECT,INSERT,UPDATE ON rockdev.overlay_display_activation TO rockdev_api;
    GRANT SELECT,INSERT,DELETE ON rockdev.overlay_display_build_input TO rockdev_api;
    GRANT USAGE ON SEQUENCE rockdev.overlay_display_parts_part_seq TO rockdev_api;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_operator') THEN
    GRANT SELECT,INSERT ON rockdev.overlay_display_releases,rockdev.overlay_display_parts TO rockdev_operator;
    GRANT SELECT,INSERT,UPDATE ON rockdev.overlay_display_activation TO rockdev_operator;
    GRANT SELECT,INSERT,DELETE ON rockdev.overlay_display_build_input TO rockdev_operator;
    GRANT USAGE ON SEQUENCE rockdev.overlay_display_parts_part_seq TO rockdev_operator;
  END IF;
END $$;
