-- Atomic replacement deletes retained current-state rows before inserting the
-- validated complete set. Grant only those DELETE paths; access entities
-- themselves continue to use retained tombstones.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT DELETE ON rockdev.subject_characteristics,
      rockdev.access_parking_place_links,
      rockdev.approach_route_legs TO rockdev_api;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='rockdev_mergin_worker') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON rockdev.subject_characteristics TO rockdev_mergin_worker;
    GRANT SELECT, INSERT ON rockdev.characteristic_mutations TO rockdev_mergin_worker;
  END IF;
END
$$;
