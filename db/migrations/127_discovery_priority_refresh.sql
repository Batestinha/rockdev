-- Resumable grid preparation and input-driven rule refreshes use the same worker.
ALTER TABLE rockdev.discovery_priority_rule_sets ADD COLUMN automatic boolean NOT NULL DEFAULT false;
CREATE TABLE rockdev.discovery_priority_seed_areas (
  boundary_id uuid NOT NULL,cell_id uuid NOT NULL REFERENCES rockdev.national_acquisition_cells(id),
  PRIMARY KEY(boundary_id,cell_id)
);
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
  GRANT SELECT,INSERT ON rockdev.discovery_priority_seed_areas TO rockdev_api;
END IF;END $$;
