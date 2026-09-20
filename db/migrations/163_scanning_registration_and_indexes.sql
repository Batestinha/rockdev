CREATE TABLE rockdev.scanning_manual_registration_passes (
  request_id uuid NOT NULL REFERENCES rockdev.scanning_manual_batches(id),source_sha256 text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(request_id,source_sha256)
);
CREATE TRIGGER scanning_manual_registration_passes_immutable BEFORE UPDATE OR DELETE ON rockdev.scanning_manual_registration_passes
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE INDEX scanning_dirty_order ON rockdev.scanning_dirty_cells(changed_at,cell_x,cell_y);
CREATE INDEX scanning_notification_sequence ON rockdev.scanning_completion_events(sequence DESC);
CREATE INDEX scanning_sources_geometry ON rockdev.discovery_sources USING gist(geography);
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
  GRANT SELECT,INSERT ON rockdev.scanning_manual_registration_passes TO rockdev_api;
END IF;END $$;
