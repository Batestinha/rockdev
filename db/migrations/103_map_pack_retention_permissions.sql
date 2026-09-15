-- Current pack work first reconciles immutable historical deletion schedules.
-- The worker already has INSERT and identity-sequence access from migration 041;
-- reading the schedule is required before appending a matching acknowledgement.
DO $conditional_grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_map_pack_worker') THEN
    GRANT SELECT ON TABLE rockdev.map_pack_retention_evidence_v2
      TO rockdev_map_pack_worker;
  END IF;
END;
$conditional_grants$;
