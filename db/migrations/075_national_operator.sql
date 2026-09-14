-- Image-owned bootstrap operators install reviewed source setup and queue bounded
-- work. They receive no IAM or cross-repository authority.
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_operator') THEN
  GRANT SELECT,INSERT ON rockdev.dgt_collection_policies,rockdev.dgt_reviewed_mainland_boundaries,
    rockdev.national_source_releases,rockdev.national_detector_profiles,rockdev.national_detector_jobs,
    rockdev.national_acquisition_plans,rockdev.national_acquisition_cells,rockdev.national_processing_control_events TO rockdev_operator;
  GRANT SELECT ON rockdev.dgt_catalog_snapshots,rockdev.dgt_collection_snapshots TO rockdev_operator;
  GRANT SELECT,UPDATE ON rockdev.national_processing_control TO rockdev_operator;
END IF; END $$;
