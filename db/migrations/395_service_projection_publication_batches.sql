-- The service projection publisher made one Mergin field version per mutation:
-- ~60 versions an hour at its publish cadence, each a full GeoPackage upload,
-- a Mergin push and its temporary files, while thousands of ready entries
-- waited (4,609 pending on 2026-11-09). A version now carries every ready
-- pending entry of one project, applied in claim order, and each entry's own
-- marker. Entries of one version share a publication batch; the ordinal is the
-- order in which their snapshots were applied, which echo verification replays.
-- A batch whose Mergin commit may have happened keeps its id while it is retried,
-- so the retry finds exactly that membership in Mergin.
ALTER TABLE rockdev.service_projection_ledger_v6
  ADD COLUMN publication_batch_id uuid,
  ADD COLUMN publication_batch_ordinal integer;
-- Every existing row has neither column, so the checks need no table scan.
ALTER TABLE rockdev.service_projection_ledger_v6
  ADD CONSTRAINT service_projection_v6_batch_columns
    CHECK ((publication_batch_id IS NULL) = (publication_batch_ordinal IS NULL)) NOT VALID,
  ADD CONSTRAINT service_projection_v6_batch_ordinal
    CHECK (publication_batch_ordinal IS NULL OR publication_batch_ordinal BETWEEN 0 AND 9999) NOT VALID;

-- Unresolved batches (publishing, or pending after a commit that may have
-- happened) are few; the publisher looks them up every cycle.
CREATE INDEX IF NOT EXISTS service_projection_v6_unresolved_batch_idx
  ON rockdev.service_projection_ledger_v6 (publication_batch_id)
  WHERE state IN ('PENDING','PUBLISHING') AND publication_batch_id IS NOT NULL;
-- Echo verification reads the entries of one native version, and marker pruning
-- reads the newest verified versions. Both scanned the whole ledger (222 MB,
-- every publisher cycle) without this index. Create it CONCURRENTLY on a live
-- database before this migration; here it is then a no-op.
CREATE INDEX IF NOT EXISTS service_projection_v6_verified_version_idx
  ON rockdev.service_projection_ledger_v6 (target_project_id, native_version)
  WHERE state='VERIFIED';

-- A verified entry's batch and place in it are part of its commitment.
CREATE OR REPLACE FUNCTION rockdev.protect_service_projection_commitment_v6()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'service projection commitments cannot be removed';
  END IF;
  IF NEW.mutation_id IS DISTINCT FROM OLD.mutation_id
    OR NEW.enqueue_order IS DISTINCT FROM OLD.enqueue_order
    OR NEW.record_kind IS DISTINCT FROM OLD.record_kind
    OR NEW.record_id IS DISTINCT FROM OLD.record_id
    OR NEW.place_id IS DISTINCT FROM OLD.place_id
    OR NEW.aggregate_revision IS DISTINCT FROM OLD.aggregate_revision
    OR NEW.actor_user_id IS DISTINCT FROM OLD.actor_user_id
    OR NEW.origin IS DISTINCT FROM OLD.origin
    OR NEW.snapshot IS DISTINCT FROM OLD.snapshot
    OR NEW.snapshot_sha256 IS DISTINCT FROM OLD.snapshot_sha256
    OR NEW.marker IS DISTINCT FROM OLD.marker
    OR NEW.marker_sha256 IS DISTINCT FROM OLD.marker_sha256
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR (OLD.target_project_id IS NOT NULL AND NEW.target_project_id IS DISTINCT FROM OLD.target_project_id)
    OR (OLD.native_service_author IS NOT NULL AND NEW.native_service_author IS DISTINCT FROM OLD.native_service_author)
    OR (OLD.native_version IS NOT NULL AND NEW.native_version IS DISTINCT FROM OLD.native_version)
    OR (OLD.native_receipt IS NOT NULL AND NEW.native_receipt IS DISTINCT FROM OLD.native_receipt)
    OR (OLD.verified_at IS NOT NULL AND NEW.verified_at IS DISTINCT FROM OLD.verified_at)
    OR (OLD.state='VERIFIED' AND NEW.state IS DISTINCT FROM OLD.state)
    OR (OLD.state='VERIFIED' AND (NEW.publication_batch_id IS DISTINCT FROM OLD.publication_batch_id
      OR NEW.publication_batch_ordinal IS DISTINCT FROM OLD.publication_batch_ordinal))
  THEN
    RAISE EXCEPTION 'service projection commitment is immutable';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION rockdev.protect_service_projection_commitment_v6() FROM PUBLIC;

-- A native echo of a batched version carries one marker per entry. Its intake
-- row names no human: each entry keeps its own actor in the ledger, its receipt
-- and its echo audit event.
DO $migration$ DECLARE prior_check text;
BEGIN
  SELECT pg_get_expr(conbin,conrelid) INTO prior_check FROM pg_constraint
  WHERE conrelid='rockdev.intake_batches'::regclass
    AND conname='rockdev_intake_batch_provenance_kind_check';
  IF prior_check IS NULL OR position('ROCKDEV_SERVICE_PROJECTION_NATIVE_V6' IN prior_check)=0 THEN
    RAISE EXCEPTION 'reviewed service projection intake provenance check is missing';
  END IF;
  ALTER TABLE rockdev.intake_batches DROP CONSTRAINT rockdev_intake_batch_provenance_kind_check;
  EXECUTE format('ALTER TABLE rockdev.intake_batches ADD CONSTRAINT rockdev_intake_batch_provenance_kind_check CHECK ((%s) OR coalesce((
    provenance_kind=''ROCKDEV_SERVICE_PROJECTION_BATCH_NATIVE_V6''
    AND project_id=''rockdev-field-v5'' AND project_version>=3
    AND field_schema_version=''rockdev-field-v5'' AND outcome=''APPLIED''
    AND change_count=0 AND applied_count=0 AND quarantined_count=0
    AND actor_user_id IS NULL
    AND source_geopackage_path=''rockdev.gpkg'' AND source_geopackage_size>0
    AND source_geopackage_sha1 IS NOT NULL AND source_geopackage_sha256 IS NOT NULL
    AND source_change_kind=''UPDATED''::rockdev.mergin_source_change_kind
    AND native_changeset_sha256 IS NULL
    AND char_length(mergin_author) BETWEEN 1 AND 255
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
    AND payload->>''publicationBatchId'' ~ ''^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$''
    AND jsonb_typeof(payload->''changes'')=''array'' AND jsonb_array_length(payload->''changes'')=0
    AND jsonb_typeof(payload->''publicationMarkers'')=''array''
    AND jsonb_array_length(payload->''publicationMarkers'') BETWEEN 2 AND 1000
    AND NOT jsonb_path_exists(payload,''$.publicationMarkers[*] ? (!(@.kind == "SERVICE_PROJECTION_V6"))'')
  ),false))',prior_check);
END $migration$;

ALTER TABLE rockdev.intake_batches DROP CONSTRAINT intake_actor_or_verified_service;
ALTER TABLE rockdev.intake_batches ADD CONSTRAINT intake_actor_or_verified_service CHECK(actor_user_id IS NOT NULL OR coalesce(
  provenance_kind IN ('ROCKDEV_SERVICE_PROJECTION_NATIVE_V6','MERGIN_NATIVE_GPKG_V1')
  AND jsonb_array_length(payload->'publicationMarkers')=1
  AND payload#>>'{publicationMarkers,0,kind}'='SERVICE_PROJECTION_V6',false) OR coalesce(
  provenance_kind='ROCKDEV_SERVICE_PROJECTION_BATCH_NATIVE_V6'
  AND jsonb_array_length(payload->'publicationMarkers')>=2,false));

-- The cursor advances over a batched version only when every marker binds a
-- verified ledger entry of that project, version, author and batch, and every
-- entry recorded in that version has its marker. Single-entry echoes, template
-- upgrades and human intake are unchanged.
DO $guard$ DECLARE definition text; BEGIN
  SELECT pg_get_functiondef('rockdev.advance_mergin_project_cursor()'::regprocedure) INTO definition;
  IF position('projection.actor_user_id IS NOT DISTINCT FROM NEW.actor_user_id' IN definition)=0
    OR position('ROCKDEV_FIELD_V5_TEMPLATE_UPGRADE_V2' IN definition)=0 THEN
    RAISE EXCEPTION 'reviewed Mergin cursor trigger is missing';
  END IF;
END $guard$;
CREATE OR REPLACE FUNCTION rockdev.advance_mergin_project_cursor()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE registered_project rockdev.mergin_projects%ROWTYPE;
  native_marker jsonb; projection rockdev.service_projection_ledger_v6%ROWTYPE;
  service_echo boolean := false; template_upgrade boolean := false;
  batch_markers integer; batch_matched integer; batch_entries integer; batch_ledgers integer;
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
  IF NEW.provenance_kind='ROCKDEV_SERVICE_PROJECTION_BATCH_NATIVE_V6' THEN
    batch_markers:=jsonb_array_length(NEW.payload->'publicationMarkers');
    PERFORM 1 FROM rockdev.service_projection_ledger_v6 entry
      WHERE entry.target_project_id=NEW.project_id AND entry.native_version=NEW.project_version
        AND entry.state='VERIFIED' FOR UPDATE;
    SELECT count(*),count(DISTINCT entry.mutation_id) INTO batch_matched,batch_ledgers
    FROM jsonb_array_elements(NEW.payload->'publicationMarkers') AS item(native)
    JOIN rockdev.service_projection_ledger_v6 entry ON entry.mutation_id::text=item.native->>'ledgerId'
    WHERE item.native->>'kind'='SERVICE_PROJECTION_V6'
      AND entry.target_project_id=NEW.project_id AND entry.state='VERIFIED'
      AND entry.native_version=NEW.project_version
      AND entry.native_service_author=NEW.mergin_author
      AND entry.publication_batch_id::text=NEW.payload->>'publicationBatchId'
      AND item.native->>'path'='service-projections-v6/'||entry.mutation_id::text||'.json'
      AND item.native->>'sha256'=entry.marker_sha256;
    SELECT count(*) INTO batch_entries FROM rockdev.service_projection_ledger_v6 entry
    WHERE entry.target_project_id=NEW.project_id AND entry.native_version=NEW.project_version
      AND entry.state='VERIFIED';
    service_echo:=NEW.actor_user_id IS NULL AND batch_markers>=2 AND batch_matched=batch_markers
      AND batch_ledgers=batch_markers AND batch_entries=batch_markers;
    IF NOT service_echo THEN RAISE EXCEPTION 'unverified service projection batch echo'; END IF;
  ELSIF jsonb_typeof(NEW.payload->'publicationMarkers')='array' THEN
    IF jsonb_array_length(NEW.payload->'publicationMarkers')=1 THEN native_marker:=NEW.payload->'publicationMarkers'->0; END IF;
    IF native_marker->>'kind'='SERVICE_PROJECTION_V6' THEN
      SELECT * INTO projection FROM rockdev.service_projection_ledger_v6
      WHERE mutation_id=(native_marker->>'ledgerId')::uuid FOR UPDATE;
      service_echo:=FOUND AND projection.target_project_id=NEW.project_id
        AND projection.actor_user_id IS NOT DISTINCT FROM NEW.actor_user_id
        AND projection.native_service_author=NEW.mergin_author
        AND projection.state IN ('PUBLISHING','VERIFIED')
        AND (projection.native_version IS NULL OR projection.native_version=NEW.project_version)
        AND native_marker->>'path'='service-projections-v6/'||projection.mutation_id::text||'.json'
        AND native_marker->>'sha256'=projection.marker_sha256;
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
