-- Derived cartography never replaces immutable source geometry or scan receipts.
CREATE TABLE rockdev.icnf_overlay_releases (
  id uuid PRIMARY KEY, fingerprint text NOT NULL UNIQUE CHECK(fingerprint~'^[a-f0-9]{64}$'),
  processing_version integer NOT NULL CHECK(processing_version=1), sources jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.icnf_overlay_parts (
  release_id uuid NOT NULL REFERENCES rockdev.icnf_overlay_releases(id),
  kind text NOT NULL CHECK(kind IN ('fill','boundary','point')),
  zoom_band smallint NOT NULL CHECK(zoom_band IN (5,8,11,16)),part integer NOT NULL,
  geometry public.geometry(Geometry,3857) NOT NULL,PRIMARY KEY(release_id,zoom_band,kind,part)
);
CREATE INDEX icnf_overlay_parts_spatial ON rockdev.icnf_overlay_parts USING gist(geometry);
CREATE TABLE rockdev.icnf_overlay_activation (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  release_id uuid REFERENCES rockdev.icnf_overlay_releases(id),
  failure text, attempted_at timestamptz
);
INSERT INTO rockdev.icnf_overlay_activation(singleton) VALUES(true);
CREATE TABLE rockdev.land_data_releases (
  id uuid PRIMARY KEY,source_key text NOT NULL CHECK(source_key IN ('cos2025','ifap-baldios2025')),
  manifest jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.land_data_sources (
  key text PRIMARY KEY CHECK(key IN ('cos2025','ifap-baldios2025')),enabled boolean NOT NULL DEFAULT true,
  active_release_id uuid REFERENCES rockdev.land_data_releases(id),
  state text NOT NULL CHECK(state IN ('PENDING','BUILDING','READY','FAILED')),
  failure text,next_refresh_at timestamptz,claim_token uuid,claim_until timestamptz,
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),requested_by uuid NOT NULL
);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['icnf_overlay_releases','icnf_overlay_parts','land_data_releases'] LOOP
    EXECUTE format('CREATE TRIGGER immutable_record BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record()',t);
    EXECUTE format('CREATE TRIGGER immutable_truncate BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record()',t);
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT ON rockdev.icnf_overlay_releases,rockdev.icnf_overlay_parts TO rockdev_api;
    GRANT SELECT,UPDATE ON rockdev.icnf_overlay_activation TO rockdev_api;
    GRANT SELECT ON rockdev.land_data_releases TO rockdev_api;
    GRANT SELECT,INSERT,UPDATE ON rockdev.land_data_sources TO rockdev_api;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_operator') THEN
    GRANT SELECT,INSERT ON rockdev.land_data_releases TO rockdev_operator;
    GRANT SELECT,UPDATE ON rockdev.land_data_sources TO rockdev_operator;
  END IF;
END $$;
