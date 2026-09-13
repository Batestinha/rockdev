-- Geology is an optional current-catalog source. Retain immutable requests,
-- manifests and receipts; omitted geology must have no partial source binding.
ALTER TABLE rockdev.map_pack_requests_v2
  ALTER COLUMN geology_source_id DROP NOT NULL,
  ALTER COLUMN geology_source_version DROP NOT NULL,
  ALTER COLUMN geology_sha256 DROP NOT NULL,
  ALTER COLUMN geology_byte_size DROP NOT NULL,
  ADD CONSTRAINT map_pack_v2_complete_geology_binding CHECK (
    num_nonnulls(geology_source_id, geology_source_version, geology_sha256, geology_byte_size)
      IN (0, 4)
  );

ALTER TABLE rockdev.map_pack_bundle_manifests_v2
  ALTER COLUMN geology_header DROP NOT NULL,
  DROP CONSTRAINT map_pack_bundle_manifests_v2_entry_names_check,
  DROP CONSTRAINT map_pack_bundle_manifests_v2_usage_class_check,
  ADD CONSTRAINT map_pack_v2_exact_entries CHECK (
    (geology_header IS NULL AND
      entry_names = ARRAY['manifest.json','maps/imagery.pmtiles']::text[] AND
      jsonb_array_length(canonical_manifest->'sources') = 1) OR
    (geology_header IS NOT NULL AND
      entry_names = ARRAY['manifest.json','maps/imagery.pmtiles','maps/geology.pmtiles']::text[] AND
      jsonb_array_length(canonical_manifest->'sources') = 2 AND usage_class = 'NON_COMMERCIAL')
  ),
  ADD CONSTRAINT map_pack_v2_usage_class CHECK (
    usage_class IN ('COMMERCIAL', 'NON_COMMERCIAL') AND
    canonical_manifest->>'usageClass' = usage_class
  );

DO $api_manifest_reads$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_api') THEN
    GRANT SELECT ON rockdev.map_pack_bundle_manifests_v2 TO rockdev_api;
  END IF;
END;
$api_manifest_reads$;
