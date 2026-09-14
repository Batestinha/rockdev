-- Trigger invocation does not require granting runtime roles direct EXECUTE.
-- PostgreSQL's default PUBLIC grant made these six new trigger functions appear
-- in unrelated workers' effective function allowlists after the national upgrade.
-- Preserve the existing worker assertions and remove that unintended authority.
REVOKE ALL ON FUNCTION
  rockdev.validate_offline_batch_field_version(),
  rockdev.retain_national_map_pack_evidence(),
  rockdev.guard_national_map_pack_work(),
  rockdev.guard_national_map_pack_request(),
  rockdev.guard_national_map_pack_receipt(),
  rockdev.guard_national_map_pack_publication()
FROM PUBLIC;
