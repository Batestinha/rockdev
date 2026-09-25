-- The reviewed empty field-v5 v1 to v2 schema upgrade has no native row
-- changeset. Retain its verified native manifest and audit event as the only
-- permitted no-change UPDATED receipt. This migration sorts before 206.
DO $migration$ DECLARE prior_check text;
BEGIN
  SELECT pg_get_expr(conbin,conrelid) INTO prior_check FROM pg_constraint
  WHERE conrelid='rockdev.intake_batches'::regclass
    AND conname='rockdev_intake_batch_provenance_kind_check';
  IF prior_check IS NULL THEN RAISE EXCEPTION 'intake provenance check missing'; END IF;
  ALTER TABLE rockdev.intake_batches DROP CONSTRAINT rockdev_intake_batch_provenance_kind_check;
  EXECUTE format('ALTER TABLE rockdev.intake_batches ADD CONSTRAINT rockdev_intake_batch_provenance_kind_check CHECK ((%s) OR coalesce((
    provenance_kind=''ROCKDEV_FIELD_V5_TEMPLATE_UPGRADE_V2''
    AND project_id=''rockdev-field-v5'' AND project_version=2
    AND field_schema_version=''rockdev-field-v5'' AND outcome=''APPLIED''
    AND change_count=0 AND applied_count=0 AND quarantined_count=0
    AND source_geopackage_path=''rockdev.gpkg'' AND source_geopackage_size>0
    AND source_geopackage_sha1 IS NOT NULL AND source_geopackage_sha256 IS NOT NULL
    AND source_change_kind=''UPDATED''::rockdev.mergin_source_change_kind
    AND native_changeset_sha256 IS NULL
    AND mergin_author=''topomare-operator''
    AND actor_user_id=''00000000-0000-4000-8000-000000000001''::uuid
    AND payload->>''schemaVersion''=''1''
    AND payload->>''provenanceKind''=provenance_kind
    AND payload->>''projectId''=project_id
    AND payload->>''projectVersion''=project_version::text
    AND payload->>''versionManifestSha256''=version_manifest_sha256
    AND payload->>''fieldSchemaVersion''=field_schema_version
    AND payload->>''merginAuthor''=mergin_author
    AND payload->>''sourceGeoPackagePath''=source_geopackage_path
    AND payload->>''sourceGeoPackageSize''=source_geopackage_size::text
    AND payload->>''sourceGeoPackageSha1''=source_geopackage_sha1
    AND payload->>''sourceGeoPackageSha256''=source_geopackage_sha256
    AND payload->>''sourceChangeKind''=source_change_kind::text
    AND jsonb_typeof(payload->''changes'')=''array''
    AND jsonb_array_length(payload->''changes'')=0
  ),false))',prior_check);
END $migration$;

CREATE OR REPLACE FUNCTION rockdev.advance_mergin_project_cursor()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE registered_project rockdev.mergin_projects%ROWTYPE;
  marker jsonb; projection rockdev.service_projection_ledger_v6%ROWTYPE;
  service_echo boolean := false; template_upgrade boolean := false;
BEGIN
  SELECT * INTO registered_project FROM rockdev.mergin_projects WHERE id=NEW.project_id FOR UPDATE;
  IF NOT FOUND OR NOT registered_project.enabled THEN RAISE EXCEPTION 'Mergin project is unavailable'; END IF;
  IF NEW.field_schema_version<>registered_project.field_schema_version THEN
    RAISE EXCEPTION 'field schema version does not match registered project'; END IF;
  IF NEW.project_version<>registered_project.last_reconciled_version+1 THEN
    RAISE EXCEPTION 'Mergin project version gap'; END IF;
  IF NEW.provenance_kind='ROCKDEV_FIELD_V5_TEMPLATE_UPGRADE_V2' THEN
    template_upgrade:=NEW.project_id='rockdev-field-v5' AND NEW.project_version=2
      AND registered_project.last_reconciled_version=1
      AND registered_project.project_path='topomare/rockdev-field-v5'
      AND NEW.mergin_author='topomare-operator'
      AND NEW.actor_user_id=registered_project.registrar_user_id
      AND NEW.payload->>'providerNamespace'=registered_project.provider_namespace
      AND NEW.payload->>'upstreamProjectId'=registered_project.upstream_project_id::text
      AND NEW.payload->>'projectPath'=registered_project.project_path
      AND EXISTS (SELECT 1 FROM rockdev.audit_events audit
        WHERE audit.id::text=NEW.payload->>'templateUpgradeAuditEventId'
          AND audit.action='rockdev.mergin.field_template.upgraded'
          AND audit.target_type='rockdev.mergin_project' AND audit.target_id=NEW.project_id
          AND audit.actor_user_id=NEW.actor_user_id
          AND audit.detail->>'fromVersion'='1' AND audit.detail->>'toVersion'='2'
          AND audit.detail->>'nativeAuthorLogin'=NEW.mergin_author
          AND audit.detail->>'nativeManifestSha256'=NEW.version_manifest_sha256
          AND audit.detail->>'manifestSha256'=NEW.payload->>'templateManifestSha256');
    IF NOT template_upgrade THEN RAISE EXCEPTION 'unverified field-v5 template upgrade'; END IF;
  END IF;
  IF jsonb_typeof(NEW.payload->'publicationMarkers')='array' THEN
    IF jsonb_array_length(NEW.payload->'publicationMarkers')=1 THEN marker:=NEW.payload->'publicationMarkers'->0; END IF;
    IF marker->>'kind'='SERVICE_PROJECTION_V6' THEN
      SELECT * INTO projection FROM rockdev.service_projection_ledger_v6
      WHERE mutation_id=(marker->>'ledgerId')::uuid FOR UPDATE;
      service_echo:=FOUND AND projection.target_project_id=NEW.project_id
        AND projection.actor_user_id=NEW.actor_user_id
        AND projection.native_service_author=NEW.mergin_author
        AND projection.state IN ('PUBLISHING','VERIFIED')
        AND (projection.native_version IS NULL OR projection.native_version=NEW.project_version)
        AND marker->>'path'='service-projections-v6/'||projection.mutation_id::text||'.json'
        AND marker->>'sha256'=projection.marker_sha256;
      IF NOT service_echo THEN RAISE EXCEPTION 'unverified service projection echo'; END IF;
    END IF;
  END IF;
  IF NOT service_echo AND NOT template_upgrade AND NOT EXISTS (
    SELECT 1 FROM rockdev.mergin_project_memberships membership
    JOIN rockdev.mergin_account_projections account ON account.mergin_username=membership.mergin_username
      AND account.user_id=membership.user_id
    WHERE membership.project_id=NEW.project_id AND membership.mergin_username=NEW.mergin_author
      AND membership.user_id=NEW.actor_user_id AND membership.active AND account.active
  ) THEN RAISE EXCEPTION 'Mergin author has no active project account projection'; END IF;
  UPDATE rockdev.mergin_projects SET last_reconciled_version=NEW.project_version,
    last_changeset_sha256=NEW.changeset_sha256,last_reconciled_at=NEW.reconciled_at,
    last_reconciled_batch_id=NEW.id WHERE id=NEW.project_id;
  RETURN NEW;
END $$;
