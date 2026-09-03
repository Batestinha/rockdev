-- One-way evidence for the active v2 hierarchy epoch. Legacy sites and their
-- pre-cutover Boulders are retained as read-only history and are never copied
-- into the new hierarchy.

CREATE TABLE rockdev.hierarchy_epoch_cutovers (
  id uuid PRIMARY KEY,
  epoch integer NOT NULL UNIQUE CHECK (epoch = 2),
  protected_backup_sha256 text NOT NULL CHECK (protected_backup_sha256 ~ '^[a-f0-9]{64}$'),
  drained_legacy_offline_evidence_sha256 text NOT NULL CHECK (
    drained_legacy_offline_evidence_sha256 ~ '^[a-f0-9]{64}$'
  ),
  drained_mergin_evidence_sha256 text NOT NULL CHECK (drained_mergin_evidence_sha256 ~ '^[a-f0-9]{64}$'),
  mergin_version text NOT NULL CHECK (length(btrim(mergin_version)) BETWEEN 1 AND 120),
  catalog_reader_versions text[] NOT NULL CHECK (
    ARRAY['map-catalog.v1','map-catalog.v2','map-catalog.v3']::text[] <@ catalog_reader_versions
  ),
  workspace_reader_versions smallint[] NOT NULL CHECK (
    ARRAY[1,2,3,4]::smallint[] <@ workspace_reader_versions
  ),
  activated_by uuid NOT NULL,
  activated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE rockdev.legacy_place_retirement_ledger (
  id uuid PRIMARY KEY,
  cutover_id uuid NOT NULL REFERENCES rockdev.hierarchy_epoch_cutovers(id) ON DELETE RESTRICT,
  entity_kind text NOT NULL CHECK (entity_kind IN ('SITE', 'BOULDER')),
  legacy_site_id uuid NOT NULL REFERENCES rockdev.development_sites(id) ON DELETE RESTRICT,
  legacy_boulder_id uuid REFERENCES rockdev.boulders(id) ON DELETE RESTRICT,
  aggregate_snapshot jsonb NOT NULL CHECK (jsonb_typeof(aggregate_snapshot) = 'object'),
  aggregate_sha256 text NOT NULL CHECK (aggregate_sha256 ~ '^[a-f0-9]{64}$'),
  retired_at timestamptz NOT NULL,
  CHECK ((entity_kind = 'SITE') = (legacy_boulder_id IS NULL)),
  UNIQUE (cutover_id, entity_kind, legacy_site_id, legacy_boulder_id)
);
CREATE UNIQUE INDEX rockdev_legacy_site_retirement_unique
ON rockdev.legacy_place_retirement_ledger (cutover_id, legacy_site_id)
WHERE entity_kind = 'SITE';
CREATE UNIQUE INDEX rockdev_legacy_boulder_retirement_unique
ON rockdev.legacy_place_retirement_ledger (cutover_id, legacy_boulder_id)
WHERE entity_kind = 'BOULDER';

-- The cutover and complete legacy snapshot are one operation.  Taking the
-- shared spatial-mutation advisory lock serializes against the reconciler;
-- table locks close the remaining direct-write window before the cutover row
-- activates the legacy write guards below.
CREATE FUNCTION rockdev.activate_hierarchy_epoch_v2(
  p_protected_backup_sha256 text,
  p_drained_legacy_offline_evidence_sha256 text,
  p_drained_mergin_evidence_sha256 text,
  p_mergin_version text,
  p_activated_by uuid,
  p_catalog_reader_versions text[] DEFAULT ARRAY[
    'map-catalog.v1', 'map-catalog.v2', 'map-catalog.v3'
  ]::text[],
  p_workspace_reader_versions smallint[] DEFAULT ARRAY[1, 2, 3, 4]::smallint[]
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rockdev
AS $$
DECLARE
  cutover_id uuid := public.gen_random_uuid();
  retired_at timestamptz := clock_timestamp();
  pending_offline_count bigint;
  expected_site_count bigint;
  expected_boulder_count bigint;
  inserted_site_count bigint;
  inserted_boulder_count bigint;
BEGIN
  IF p_protected_backup_sha256 !~ '^[a-f0-9]{64}$'
     OR p_drained_legacy_offline_evidence_sha256 !~ '^[a-f0-9]{64}$'
     OR p_drained_mergin_evidence_sha256 !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'hierarchy cutover evidence digests must be lowercase SHA-256 values';
  END IF;
  IF length(btrim(p_mergin_version)) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'hierarchy cutover Mergin version is invalid';
  END IF;
  IF p_activated_by IS NULL THEN
    RAISE EXCEPTION 'hierarchy cutover requires an opaque Platform subject';
  END IF;
  IF NOT ARRAY['map-catalog.v1','map-catalog.v2','map-catalog.v3']::text[]
      <@ p_catalog_reader_versions
     OR NOT ARRAY[1,2,3,4]::smallint[] <@ p_workspace_reader_versions THEN
    RAISE EXCEPTION 'hierarchy cutover requires all legacy and current readers';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('rockdev:site-spatial-mutation', 0)
  );
  LOCK TABLE rockdev.development_sites, rockdev.boulders
    IN SHARE ROW EXCLUSIVE MODE;

  IF EXISTS (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch = 2) THEN
    RAISE EXCEPTION 'hierarchy epoch 2 is already active';
  END IF;

  SELECT count(*) INTO pending_offline_count
  FROM rockdev.offline_sync_batches
  WHERE stage IN ('QUEUED', 'PUBLISHING', 'MERGIN_COMMITTED', 'INTAKING')
    AND submission_state <> 'CANCELLED';
  IF pending_offline_count <> 0 THEN
    RAISE EXCEPTION 'hierarchy cutover requires drained offline/Mergin batches (% pending)',
      pending_offline_count;
  END IF;

  SELECT count(*) INTO expected_site_count FROM rockdev.development_sites;
  SELECT count(*) INTO expected_boulder_count
  FROM rockdev.boulders WHERE place_epoch = 1;

  INSERT INTO rockdev.hierarchy_epoch_cutovers (
    id, epoch, protected_backup_sha256,
    drained_legacy_offline_evidence_sha256, drained_mergin_evidence_sha256,
    mergin_version, catalog_reader_versions, workspace_reader_versions,
    activated_by, activated_at
  ) VALUES (
    cutover_id, 2, p_protected_backup_sha256,
    p_drained_legacy_offline_evidence_sha256, p_drained_mergin_evidence_sha256,
    btrim(p_mergin_version), p_catalog_reader_versions, p_workspace_reader_versions,
    p_activated_by, retired_at
  );

  INSERT INTO rockdev.legacy_place_retirement_ledger (
    id, cutover_id, entity_kind, legacy_site_id, legacy_boulder_id,
    aggregate_snapshot, aggregate_sha256, retired_at
  )
  SELECT public.gen_random_uuid(), cutover_id, 'SITE', site.id, NULL,
         snapshot.value,
         encode(public.digest(
           convert_to(rockdev.canonical_json(snapshot.value), 'UTF8'), 'sha256'
         ), 'hex'),
         retired_at
  FROM rockdev.development_sites AS site
  CROSS JOIN LATERAL (
    SELECT (to_jsonb(site) - 'location') || jsonb_build_object(
      'location', public.ST_AsGeoJSON(site.location, 9, 0)::jsonb
    ) AS value
  ) AS snapshot;
  GET DIAGNOSTICS inserted_site_count = ROW_COUNT;

  INSERT INTO rockdev.legacy_place_retirement_ledger (
    id, cutover_id, entity_kind, legacy_site_id, legacy_boulder_id,
    aggregate_snapshot, aggregate_sha256, retired_at
  )
  SELECT public.gen_random_uuid(), cutover_id, 'BOULDER', boulder.site_id, boulder.id,
         snapshot.value,
         encode(public.digest(
           convert_to(rockdev.canonical_json(snapshot.value), 'UTF8'), 'sha256'
         ), 'hex'),
         retired_at
  FROM rockdev.boulders AS boulder
  CROSS JOIN LATERAL (
    SELECT (to_jsonb(boulder) - 'location') || jsonb_build_object(
      'location', CASE WHEN boulder.location IS NULL THEN NULL::jsonb
        ELSE public.ST_AsGeoJSON(boulder.location, 9, 0)::jsonb END
    ) AS value
  ) AS snapshot
  WHERE boulder.place_epoch = 1;
  GET DIAGNOSTICS inserted_boulder_count = ROW_COUNT;

  IF inserted_site_count <> expected_site_count
     OR inserted_boulder_count <> expected_boulder_count THEN
    RAISE EXCEPTION 'hierarchy cutover retirement snapshot is incomplete';
  END IF;

  INSERT INTO rockdev.audit_events (
    actor_user_id, action, target_type, target_id, detail, occurred_at
  ) VALUES (
    p_activated_by, 'rockdev.hierarchy.epoch_v2.activated',
    'rockdev.hierarchy_epoch_cutover', cutover_id::text,
    jsonb_build_object(
      'epoch', 2,
      'legacySiteCount', inserted_site_count,
      'legacyBoulderCount', inserted_boulder_count,
      'protectedBackupSha256', p_protected_backup_sha256,
      'drainedLegacyOfflineEvidenceSha256',
        p_drained_legacy_offline_evidence_sha256,
      'drainedMerginEvidenceSha256', p_drained_mergin_evidence_sha256,
      'merginVersion', btrim(p_mergin_version)
    ),
    retired_at
  );
  INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
  VALUES (
    'rockdev.hierarchy.epoch_v2.activated', cutover_id,
    jsonb_build_object(
      'cutoverId', cutover_id,
      'epoch', 2,
      'legacySiteCount', inserted_site_count,
      'legacyBoulderCount', inserted_boulder_count
    )
  );
  RETURN cutover_id;
END;
$$;

CREATE FUNCTION rockdev.reject_legacy_write_after_hierarchy_cutover()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch = 2) THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'boulders' AND
     coalesce(CASE WHEN TG_OP = 'INSERT' THEN NEW.place_epoch ELSE OLD.place_epoch END, 1) = 2 THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'legacy sites and pre-cutover Boulders are read-only history';
END;
$$;

CREATE TRIGGER rockdev_legacy_site_cutover_guard
BEFORE INSERT OR UPDATE OR DELETE ON rockdev.development_sites
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_legacy_write_after_hierarchy_cutover();
CREATE TRIGGER rockdev_legacy_boulder_cutover_guard
BEFORE INSERT OR UPDATE OR DELETE ON rockdev.boulders
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_legacy_write_after_hierarchy_cutover();

CREATE FUNCTION rockdev.require_active_hierarchy_for_v2_write()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch = 2) THEN
    RAISE EXCEPTION 'hierarchy epoch 2 is not active';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER rockdev_v2_container_requires_cutover
BEFORE INSERT ON rockdev.development_place_containers
FOR EACH ROW EXECUTE FUNCTION rockdev.require_active_hierarchy_for_v2_write();
CREATE TRIGGER rockdev_v2_boulder_requires_cutover
BEFORE INSERT ON rockdev.boulders
FOR EACH ROW WHEN (NEW.place_epoch = 2)
EXECUTE FUNCTION rockdev.require_active_hierarchy_for_v2_write();

REVOKE ALL ON FUNCTION
  rockdev.reject_legacy_write_after_hierarchy_cutover(),
  rockdev.require_active_hierarchy_for_v2_write(),
  rockdev.activate_hierarchy_epoch_v2(text, text, text, text, uuid, text[], smallint[])
FROM PUBLIC;

DO $immutable_triggers$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'hierarchy_epoch_cutovers', 'legacy_place_retirement_ledger'
  ]
  LOOP
    EXECUTE format(
      'CREATE TRIGGER rockdev_%s_immutable BEFORE UPDATE OR DELETE ON rockdev.%I '
      || 'FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change()',
      table_name, table_name
    );
    EXECUTE format(
      'CREATE TRIGGER rockdev_%s_reject_truncate BEFORE TRUNCATE ON rockdev.%I '
      || 'FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change()',
      table_name, table_name
    );
  END LOOP;
END;
$immutable_triggers$;

DO $conditional_grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_operator') THEN
    GRANT SELECT ON TABLE
      rockdev.hierarchy_epoch_cutovers,
      rockdev.legacy_place_retirement_ledger
    TO rockdev_operator;
    GRANT EXECUTE ON FUNCTION
      rockdev.activate_hierarchy_epoch_v2(text, text, text, text, uuid, text[], smallint[])
    TO rockdev_operator;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_api') THEN
    GRANT SELECT ON TABLE
      rockdev.hierarchy_epoch_cutovers,
      rockdev.legacy_place_retirement_ledger
    TO rockdev_api;
  END IF;
END;
$conditional_grants$;
