-- Provisioning creates the empty upstream project as the dedicated operator.
-- Permit that same immutable author to publish exactly one empty GeoPackage
-- template at v1. All domain-bearing and later versions still require an
-- active project-scoped account projection.

CREATE OR REPLACE FUNCTION rockdev.advance_mergin_project_cursor()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  registered_project rockdev.mergin_projects%ROWTYPE;
BEGIN
  SELECT * INTO registered_project
  FROM rockdev.mergin_projects
  WHERE id = NEW.project_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'unknown Mergin project %', NEW.project_id;
  END IF;
  IF NOT registered_project.enabled THEN
    RAISE EXCEPTION 'Mergin project % is disabled', NEW.project_id;
  END IF;
  IF NEW.field_schema_version <> registered_project.field_schema_version THEN
    RAISE EXCEPTION 'field schema version does not match registered project';
  END IF;
  IF NEW.payload ->> 'providerNamespace' IS DISTINCT FROM registered_project.provider_namespace
     OR NEW.payload ->> 'upstreamProjectId' IS DISTINCT FROM registered_project.upstream_project_id::text
     OR NEW.payload ->> 'projectPath' IS DISTINCT FROM registered_project.project_path
     OR NEW.payload ->> 'projectVersion' IS DISTINCT FROM NEW.project_version::text
     OR NEW.payload ->> 'versionManifestSha256' IS DISTINCT FROM NEW.version_manifest_sha256
     OR NEW.payload ->> 'merginAuthor' IS DISTINCT FROM NEW.mergin_author THEN
    RAISE EXCEPTION 'Mergin intake payload does not match registered project provenance';
  END IF;
  IF NEW.provenance_kind = 'MERGIN_NATIVE_GPKG_V1'
     AND NEW.payload ->> 'fieldSchemaVersion' IS DISTINCT FROM registered_project.field_schema_version THEN
    RAISE EXCEPTION 'Mergin native GeoPackage field schema does not match registration';
  END IF;
  IF NEW.project_version <> registered_project.last_reconciled_version + 1 THEN
    RAISE EXCEPTION 'Mergin project version gap: expected %, received %',
      registered_project.last_reconciled_version + 1, NEW.project_version;
  END IF;

  IF NEW.provenance_kind = 'MERGIN_NATIVE_EMPTY_V0' THEN
    IF NEW.actor_user_id <> registered_project.registrar_user_id THEN
      RAISE EXCEPTION 'native Mergin v0 baseline actor must be the Topomare project registrar';
    END IF;
  ELSIF NEW.provenance_kind = 'MERGIN_NATIVE_GPKG_V1' THEN
    IF NOT (
      NEW.project_version = 1
      AND NEW.source_change_kind = 'ADDED'
      AND NEW.change_count = 0
      AND NEW.applied_count = 0
      AND NEW.quarantined_count = 0
      AND NEW.actor_user_id = registered_project.registrar_user_id
      AND EXISTS (
        SELECT 1
        FROM rockdev.intake_batches AS baseline
        WHERE baseline.project_id = NEW.project_id
          AND baseline.project_version = 0
          AND baseline.provenance_kind = 'MERGIN_NATIVE_EMPTY_V0'
          AND baseline.outcome = 'APPLIED'
          AND baseline.actor_user_id = registered_project.registrar_user_id
          AND baseline.mergin_author = NEW.mergin_author
          AND baseline.finalized_at IS NOT NULL
      )
    ) AND NOT EXISTS (
      SELECT 1
      FROM rockdev.mergin_project_memberships AS membership
      JOIN rockdev.mergin_account_projections AS account
        ON account.mergin_username = membership.mergin_username
       AND account.user_id = membership.user_id
      WHERE membership.project_id = NEW.project_id
        AND membership.mergin_username = NEW.mergin_author
        AND membership.user_id = NEW.actor_user_id
        AND membership.active
        AND account.active
    ) THEN
      RAISE EXCEPTION 'Mergin author has no active project account projection';
    END IF;
  ELSE
    RAISE EXCEPTION 'unsupported Mergin intake provenance kind %', NEW.provenance_kind;
  END IF;

  UPDATE rockdev.mergin_projects
  SET last_reconciled_version = NEW.project_version,
      last_changeset_sha256 = NEW.changeset_sha256,
      last_reconciled_at = NEW.reconciled_at,
      last_reconciled_batch_id = NEW.id
  WHERE id = NEW.project_id;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION rockdev.advance_mergin_project_cursor() IS
  'Advances immutable Mergin intake in order; v1 may be an empty registrar bootstrap by the accepted v0 author.';
