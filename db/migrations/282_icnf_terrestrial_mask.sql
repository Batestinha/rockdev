-- Land-only display is derived from reviewed DGT mainland geometry minus COS
-- level-1 class 9 (open water). Original ICNF/COS evidence remains immutable.
CREATE TABLE rockdev.icnf_terrestrial_masks (
  id uuid PRIMARY KEY,
  land_release_id uuid NOT NULL REFERENCES rockdev.land_data_releases(id),
  boundary_id uuid NOT NULL REFERENCES rockdev.dgt_reviewed_mainland_boundaries(id),
  manifest jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(land_release_id,boundary_id)
);
CREATE TABLE rockdev.icnf_terrestrial_mask_parts (
  mask_id uuid NOT NULL REFERENCES rockdev.icnf_terrestrial_masks(id),
  kind text NOT NULL CHECK(kind IN ('land','water')),part integer NOT NULL,
  geometry public.geometry(Geometry,3857) NOT NULL,
  PRIMARY KEY(mask_id,kind,part)
);
CREATE INDEX icnf_terrestrial_mask_spatial ON rockdev.icnf_terrestrial_mask_parts USING gist(geometry);
ALTER TABLE rockdev.icnf_overlay_releases ADD COLUMN terrestrial_mask_id uuid REFERENCES rockdev.icnf_terrestrial_masks(id);
ALTER TABLE rockdev.icnf_overlay_releases DROP CONSTRAINT icnf_overlay_releases_processing_version_check;
ALTER TABLE rockdev.icnf_overlay_releases ADD CHECK(processing_version IN (1,2));
CREATE TABLE rockdev.icnf_overlay_source_boundaries (
  release_id uuid NOT NULL REFERENCES rockdev.icnf_overlay_releases(id),
  snapshot_id uuid NOT NULL REFERENCES rockdev.scanning_source_snapshots(id),
  part integer NOT NULL,geometry public.geometry(Geometry,3857) NOT NULL,
  PRIMARY KEY(release_id,snapshot_id,part)
);
CREATE INDEX icnf_overlay_source_boundaries_spatial ON rockdev.icnf_overlay_source_boundaries USING gist(geometry);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['icnf_terrestrial_masks','icnf_terrestrial_mask_parts','icnf_overlay_source_boundaries'] LOOP
    EXECUTE format('CREATE TRIGGER immutable_record BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record()',t);
    EXECUTE format('CREATE TRIGGER immutable_truncate BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record()',t);
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
      EXECUTE format('GRANT SELECT,INSERT ON rockdev.%I TO rockdev_api',t);
    END IF;
  END LOOP;
END $$;
