-- Service projections upload a complete GeoPackage and an immutable marker.
-- Mergin CE does not expose a GeoDiff for that upload. The service publisher
-- verifies the exact prior-to-current native bytes and records this receipt.
DO $migration$ DECLARE prior_check text;
BEGIN
  SELECT pg_get_expr(conbin,conrelid) INTO prior_check FROM pg_constraint
  WHERE conrelid='rockdev.intake_batches'::regclass
    AND conname='rockdev_intake_batch_provenance_kind_check';
  IF prior_check IS NULL THEN RAISE EXCEPTION 'intake provenance check missing'; END IF;
  ALTER TABLE rockdev.intake_batches DROP CONSTRAINT rockdev_intake_batch_provenance_kind_check;
  EXECUTE format('ALTER TABLE rockdev.intake_batches ADD CONSTRAINT rockdev_intake_batch_provenance_kind_check CHECK ((%s) OR coalesce((
    provenance_kind=''ROCKDEV_SERVICE_PROJECTION_NATIVE_V6''
    AND project_id=''rockdev-field-v5'' AND project_version>=3
    AND field_schema_version=''rockdev-field-v5'' AND outcome=''APPLIED''
    AND change_count=0 AND applied_count=0 AND quarantined_count=0
    AND source_geopackage_path=''rockdev.gpkg'' AND source_geopackage_size>0
    AND source_geopackage_sha1 IS NOT NULL AND source_geopackage_sha256 IS NOT NULL
    AND source_change_kind=''UPDATED''::rockdev.mergin_source_change_kind
    AND native_changeset_sha256 IS NULL
    AND mergin_author=''rockdev-projection-service''
    AND payload->>''schemaVersion''=''1''
    AND payload->>''provenanceKind''=provenance_kind
    AND payload->>''providerNamespace''=''mergin-primary''
    AND payload->>''projectId''=project_id
    AND payload->>''projectVersion''=project_version::text
    AND payload->>''fieldSchemaVersion''=field_schema_version
    AND payload->>''versionManifestSha256''=version_manifest_sha256
    AND payload->>''merginAuthor''=mergin_author
    AND payload->>''sourceGeoPackagePath''=source_geopackage_path
    AND payload->>''sourceGeoPackageSize''=source_geopackage_size::text
    AND payload->>''sourceGeoPackageSha1''=source_geopackage_sha1
    AND payload->>''sourceGeoPackageSha256''=source_geopackage_sha256
    AND payload->>''sourceChangeKind''=source_change_kind::text
    AND payload->>''previousProjectVersion''=(project_version-1)::text
    AND jsonb_typeof(payload->''changes'')=''array'' AND jsonb_array_length(payload->''changes'')=0
    AND jsonb_typeof(payload->''publicationMarkers'')=''array''
    AND jsonb_array_length(payload->''publicationMarkers'')=1
    AND payload#>>''{publicationMarkers,0,kind}''=''SERVICE_PROJECTION_V6''
    AND payload#>>''{publicationMarkers,0,ledgerId}''=payload->>''ledgerId''
    AND payload#>>''{publicationMarkers,0,sha256}''=payload->>''markerSha256''
  ),false))',prior_check);
END $migration$;
