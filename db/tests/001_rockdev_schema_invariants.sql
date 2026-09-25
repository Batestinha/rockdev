\set ON_ERROR_STOP on

BEGIN;

DO $rockdev_schema_invariants$
DECLARE
  cross_schema_foreign_keys text;
  membership_user_attnum smallint;
  detector_table_name text;
BEGIN
  IF to_regnamespace('rockdev') IS NULL
     OR to_regclass('rockdev.development_sites') IS NULL
     OR to_regclass('rockdev.boulders') IS NULL
     OR to_regclass('rockdev.protected_photos') IS NULL
     OR to_regclass('rockdev.drawpile_export_source_publications') IS NULL
     OR to_regclass('rockdev.drawing_export_job_lines') IS NULL
     OR to_regclass('rockdev.drawpile_export_worker_claims') IS NULL
     OR to_regclass('rockdev.drawpile_export_events') IS NULL
     OR to_regclass('rockdev.mergin_browser_session_handoffs') IS NULL
     OR to_regclass('rockdev.field_assignments') IS NOT NULL
     OR to_regclass('rockdev.offline_sync_batches') IS NULL
     OR to_regclass('rockdev.offline_sync_objects') IS NULL
     OR to_regclass('rockdev.hierarchy_epoch_cutovers') IS NULL
     OR to_regclass('rockdev.legacy_place_retirement_ledger') IS NULL
     OR to_regclass('rockdev.geospatial_source_releases') IS NULL
     OR to_regclass('rockdev.detector_models') IS NULL
     OR to_regclass('rockdev.detector_runs') IS NULL
     OR to_regclass('rockdev.detector_activations') IS NULL
     OR to_regclass('rockdev.detector_candidates') IS NULL
     OR to_regclass('rockdev.detector_candidate_events') IS NULL
     OR to_regclass('rockdev.legacy_detector_epoch_retirements') IS NULL
     OR to_regclass('rockdev.detector_source_registrations') IS NULL
     OR to_regclass('rockdev.detector_source_artifacts') IS NULL
     OR to_regclass('rockdev.detector_candidate_features') IS NULL
     OR to_regclass('rockdev.detector_evidence_retention_ledger') IS NULL
     OR to_regclass('rockdev.detector_resolved_labels') IS NULL
     OR to_regclass('rockdev.detector_training_snapshots') IS NULL
     OR to_regclass('rockdev.detector_training_snapshot_items') IS NULL
     OR to_regclass('rockdev.detector_job_status_events') IS NULL
     OR to_regclass('rockdev.detector_model_status_events') IS NULL
     OR to_regclass('rockdev.detector_job_publications') IS NULL
     OR to_regclass('rockdev.topo_line_contributions') IS NULL
     OR to_regclass('rockdev.audit_events') IS NULL THEN
    RAISE EXCEPTION 'fresh Rockdev core schema is incomplete';
  END IF;

  FOREACH detector_table_name IN ARRAY ARRAY[
    'geospatial_source_releases',
    'detector_models',
    'detector_runs',
    'detector_activations',
    'detector_candidates',
    'detector_candidate_events',
    'detector_source_registrations',
    'detector_source_artifacts',
    'detector_feature_batches',
    'detector_candidate_features',
    'detector_evidence_upload_intents',
    'detector_evidence_upload_events',
    'detector_evidence_retention_ledger',
    'detector_evidence_photos',
    'detector_resolved_labels',
    'detector_field_negative_suppressions',
    'detector_field_confirmations',
    'detector_label_corrections',
    'detector_training_snapshots',
    'detector_training_snapshot_items',
    'detector_training_receipts',
    'detector_job_status_events',
    'detector_model_status_events',
    'detector_job_publications',
    'legacy_detector_epoch_retirements'
  ]
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_trigger
      WHERE tgrelid = format('rockdev.%I', detector_table_name)::regclass
        AND tgname = format('rockdev_%s_immutable', detector_table_name)
        AND NOT tgisinternal
    ) OR NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_trigger
      WHERE tgrelid = format('rockdev.%I', detector_table_name)::regclass
        AND tgname = format('rockdev_%s_reject_truncate', detector_table_name)
        AND NOT tgisinternal
    ) THEN
      RAISE EXCEPTION 'detector retention guards are incomplete for %', detector_table_name;
    END IF;
  END LOOP;

  FOREACH detector_table_name IN ARRAY ARRAY[
    'detector_runs', 'detector_activations', 'detector_candidates',
    'detector_candidate_events', 'detector_feature_batches',
    'detector_candidate_features', 'detector_candidate_reviews',
    'detector_candidate_adjudications', 'detector_resolved_labels',
    'detector_field_negative_suppressions', 'detector_field_confirmations',
    'detector_label_corrections', 'detector_training_snapshots',
    'detector_training_snapshot_items', 'detector_training_receipts',
    'detector_training_events', 'detector_job_status_events',
    'detector_job_publications'
  ]
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_trigger
      WHERE tgrelid = format('rockdev.%I', detector_table_name)::regclass
        AND tgname = format('rockdev_%s_epoch_guard', detector_table_name)
        AND NOT tgisinternal
    ) THEN
      RAISE EXCEPTION 'legacy detector write guard is missing for %', detector_table_name;
    END IF;
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'rockdev.offline_sync_batches'::regclass
      AND tgname = 'rockdev_offline_sync_batch_protected'
      AND NOT tgisinternal
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'rockdev.offline_sync_objects'::regclass
      AND tgname = 'rockdev_offline_sync_object_immutable'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'offline field retention guards are incomplete';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'rockdev.mergin_browser_session_handoffs'::regclass
      AND tgname = 'rockdev_mergin_browser_session_handoff_immutable'
      AND NOT tgisinternal
  ) OR NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'rockdev.mergin_browser_session_handoffs'::regclass
      AND tgname = 'rockdev_mergin_browser_session_handoff_reject_truncate'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'Mergin browser session handoff retention guards are incomplete';
  END IF;

  IF to_regnamespace('platform') IS NOT NULL
     OR to_regnamespace('iam') IS NOT NULL
     OR to_regnamespace('catalog') IS NOT NULL
     OR to_regnamespace('audit') IS NOT NULL THEN
    RAISE EXCEPTION 'a non-Rockdev application schema survived Rockdev extraction';
  END IF;

  SELECT string_agg(
    format('%I.%I -> %I.%I', source_namespace.nspname, source.relname,
      target_namespace.nspname, target.relname),
    ', ' ORDER BY source.relname, constraint_row.conname
  )
  INTO cross_schema_foreign_keys
  FROM pg_catalog.pg_constraint AS constraint_row
  JOIN pg_catalog.pg_class AS source
    ON source.oid = constraint_row.conrelid
  JOIN pg_catalog.pg_namespace AS source_namespace
    ON source_namespace.oid = source.relnamespace
  JOIN pg_catalog.pg_class AS target
    ON target.oid = constraint_row.confrelid
  JOIN pg_catalog.pg_namespace AS target_namespace
    ON target_namespace.oid = target.relnamespace
  WHERE constraint_row.contype = 'f'
    AND source_namespace.nspname = 'rockdev'
    AND target_namespace.nspname <> 'rockdev';

  IF cross_schema_foreign_keys IS NOT NULL THEN
    RAISE EXCEPTION 'Rockdev has cross-schema foreign keys: %', cross_schema_foreign_keys;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'rockdev'
      AND table_name = 'mergin_project_memberships'
      AND column_name = 'user_id'
      AND data_type = 'uuid'
      AND is_nullable = 'NO'
  ) THEN
    RAISE EXCEPTION 'Mergin membership opaque user UUID is missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint
    WHERE conrelid = 'rockdev.mergin_project_memberships'::regclass
      AND contype = 'c'
      AND pg_catalog.pg_get_constraintdef(oid) LIKE '%reader%'
      AND pg_catalog.pg_get_constraintdef(oid) LIKE '%writer%'
      AND pg_catalog.pg_get_constraintdef(oid) LIKE '%editor%'
  ) THEN
    RAISE EXCEPTION 'Mergin membership local role constraint is missing';
  END IF;

  SELECT attnum INTO STRICT membership_user_attnum
  FROM pg_catalog.pg_attribute
  WHERE attrelid = 'rockdev.mergin_project_memberships'::regclass
    AND attname = 'user_id'
    AND NOT attisdropped;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint AS constraint_row
    JOIN pg_catalog.pg_class AS target
      ON target.oid = constraint_row.confrelid
    JOIN pg_catalog.pg_namespace AS target_namespace
      ON target_namespace.oid = target.relnamespace
    WHERE constraint_row.conrelid = 'rockdev.mergin_project_memberships'::regclass
      AND constraint_row.contype = 'f'
      AND membership_user_attnum = ANY(constraint_row.conkey)
      AND target_namespace.nspname <> 'rockdev'
  ) THEN
    RAISE EXCEPTION 'Mergin membership user UUID crosses the Rockdev boundary';
  END IF;

  IF to_regprocedure(
    'rockdev.register_mergin_project(text,text,uuid,text,text,uuid,bigint,boolean)'
  ) IS NULL THEN
    RAISE EXCEPTION 'required eight-argument Mergin registration function is missing';
  END IF;

  IF to_regprocedure('rockdev.request_drawpile_export(uuid,uuid)') IS NULL
     OR to_regprocedure(
       'rockdev.record_drawpile_export_freeze(uuid,text,text,text,bigint,text,text,bigint,bigint,bigint,timestamp with time zone)'
     ) IS NULL
     OR to_regprocedure(
       'rockdev.claim_next_drawpile_export_verification(text,integer)'
     ) IS NULL
     OR to_regprocedure(
       'rockdev.complete_drawpile_export_verification(uuid,jsonb,jsonb)'
     ) IS NULL THEN
    RAISE EXCEPTION 'Drawpile export lifecycle boundary is incomplete';
  END IF;

  IF EXISTS (
    SELECT required.column_name
    FROM pg_catalog.unnest(ARRAY[
      'reserved_bundle_id', 'adapter_cut_contract_version',
      'adapter_cut_export_nonce', 'adapter_cut_recording_file_name',
      'adapter_cut_recording_byte_size', 'adapter_cut_recording_sha256',
      'adapter_cut_policy_binding_sha256',
      'adapter_cut_first_history_position', 'adapter_cut_sealed_at'
    ]::text[]) AS required(column_name)
    WHERE NOT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_attribute AS attribute
      WHERE attribute.attrelid = 'rockdev.drawing_export_jobs'::regclass
        AND attribute.attname = required.column_name
        AND attribute.attnum > 0
        AND NOT attribute.attisdropped
    )
  ) THEN
    RAISE EXCEPTION 'Drawpile sealed-cut evidence columns are incomplete';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.unnest(
      pg_catalog.enum_range(NULL::rockdev.export_artifact_kind)
    ) AS artifact_kind
    WHERE artifact_kind::text = 'SIGNED_MANIFEST'
  ) THEN
    RAISE EXCEPTION 'signed Drawpile manifest is not an immutable export artifact';
  END IF;

  IF to_regprocedure(
    'rockdev.prepare_drawpile_export_source_publication(uuid)'
  ) IS NULL
     OR to_regprocedure(
       'rockdev.bind_drawpile_export_source_receipt(uuid,jsonb)'
     ) IS NULL
     OR position(
       'drawpile_export_source_publications'
       IN pg_catalog.pg_get_functiondef(
         'rockdev.export_bundle_is_promotion_usable(uuid)'::regprocedure
       )
     ) = 0 THEN
    RAISE EXCEPTION 'Drawpile source publication boundary is incomplete';
  END IF;

  IF position(
    'current_user <> ''rockdev_operator'''
    IN pg_catalog.pg_get_functiondef(
      'rockdev.require_mergin_provisioning_admin(uuid)'::regprocedure
    )
  ) = 0 THEN
    RAISE EXCEPTION 'Mergin provisioning does not enforce the exact operator role';
  END IF;

  IF rockdev.canonical_json('{"b":2,"a":1}'::jsonb) <> '{"a":1,"b":2}'
     OR rockdev.canonical_json_sha256('{"b":2,"a":1}'::jsonb)
        <> '43258cff783fe7036d8a43033f830adfc60ec037382473548ac742b888292777' THEN
    RAISE EXCEPTION 'Rockdev canonical JSON contract changed';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'rockdev.audit_events'::regclass
      AND tgname = 'rockdev_audit_events_immutable'
      AND tgenabled <> 'D'
  ) THEN
    RAISE EXCEPTION 'local audit immutability trigger is missing';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc AS procedure
    JOIN pg_catalog.pg_namespace AS namespace
      ON namespace.oid = procedure.pronamespace
    CROSS JOIN LATERAL pg_catalog.aclexplode(
      coalesce(
        procedure.proacl,
        pg_catalog.acldefault('f', procedure.proowner)
      )
    ) AS privilege
    WHERE namespace.nspname = 'rockdev'
      AND privilege.grantee = 0
      AND privilege.privilege_type = 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'a Rockdev function is executable by PUBLIC';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_operator'
  ) AND (
    NOT pg_catalog.has_schema_privilege('rockdev_operator', 'rockdev', 'USAGE')
    OR NOT pg_catalog.has_table_privilege(
      'rockdev_operator', 'rockdev.mergin_provisioning_operations',
      'SELECT,INSERT,UPDATE'
    )
    OR NOT pg_catalog.has_function_privilege(
      'rockdev_operator',
      'rockdev.register_mergin_project(text,text,uuid,text,text,uuid,bigint,boolean)',
      'EXECUTE'
    )
    OR NOT pg_catalog.has_function_privilege(
      'rockdev_operator',
      'rockdev.activate_hierarchy_epoch_v2(text,text,text,text,uuid,text[],smallint[])',
      'EXECUTE'
    )
    OR NOT pg_catalog.has_function_privilege(
      'rockdev_operator',
      'rockdev.retire_legacy_detector_epoch(integer,integer,uuid,text)',
      'EXECUTE'
    )
    OR pg_catalog.has_table_privilege(
      'rockdev_operator', 'rockdev.hierarchy_epoch_cutovers', 'INSERT,UPDATE,DELETE,TRUNCATE'
    )
    OR pg_catalog.has_table_privilege(
      'rockdev_operator', 'rockdev.legacy_place_retirement_ledger',
      'INSERT,UPDATE,DELETE,TRUNCATE'
    )
    OR pg_catalog.has_table_privilege(
      'rockdev_operator', 'rockdev.legacy_detector_epoch_retirements',
      'INSERT,UPDATE,DELETE,TRUNCATE'
    )
  ) THEN
    RAISE EXCEPTION 'rockdev_operator conditional grants are incomplete';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_api'
  ) AND (
    NOT pg_catalog.has_schema_privilege('rockdev_api', 'rockdev', 'USAGE')
    OR NOT pg_catalog.has_table_privilege(
      'rockdev_api', 'rockdev.development_sites', 'SELECT,INSERT,UPDATE'
    )
    OR NOT pg_catalog.has_table_privilege(
      'rockdev_api', 'rockdev.detector_runs', 'SELECT,INSERT'
    )
    OR NOT pg_catalog.has_table_privilege(
      'rockdev_api', 'rockdev.detector_candidate_events', 'SELECT,INSERT'
    )
    OR NOT pg_catalog.has_table_privilege(
      'rockdev_api', 'rockdev.legacy_detector_epoch_retirements', 'SELECT'
    )
    OR NOT pg_catalog.has_table_privilege(
      'rockdev_api', 'rockdev.dgt_catalog_snapshots', 'SELECT,INSERT'
    )
    OR NOT pg_catalog.has_table_privilege(
      'rockdev_api', 'rockdev.dgt_collection_snapshots', 'SELECT,INSERT'
    )
    OR NOT pg_catalog.has_table_privilege(
      'rockdev_api', 'rockdev.dgt_acquisition_claims', 'SELECT,INSERT'
    )
    OR pg_catalog.has_table_privilege(
      'rockdev_api', 'rockdev.detector_runs', 'UPDATE,DELETE,TRUNCATE'
    )
    OR pg_catalog.has_table_privilege(
      'rockdev_api', 'rockdev.detector_candidate_events', 'UPDATE,DELETE,TRUNCATE'
    )
    OR pg_catalog.has_table_privilege(
      'rockdev_api', 'rockdev.legacy_detector_epoch_retirements',
      'INSERT,UPDATE,DELETE,TRUNCATE'
    )
    OR pg_catalog.has_table_privilege(
      'rockdev_api', 'rockdev.dgt_catalog_snapshots', 'UPDATE,DELETE,TRUNCATE'
    )
    OR pg_catalog.has_table_privilege(
      'rockdev_api', 'rockdev.dgt_collection_snapshots', 'UPDATE,DELETE,TRUNCATE'
    )
    OR pg_catalog.has_table_privilege(
      'rockdev_api', 'rockdev.dgt_acquisition_claims', 'UPDATE,DELETE,TRUNCATE'
    )
    OR NOT pg_catalog.has_function_privilege(
      'rockdev_api', 'rockdev.start_topo(uuid,uuid,text)', 'EXECUTE'
    )
    OR NOT pg_catalog.has_function_privilege(
      'rockdev_api',
      'rockdev.prepare_drawpile_export_source_publication(uuid)',
      'EXECUTE'
    )
    OR NOT pg_catalog.has_function_privilege(
      'rockdev_api',
      'rockdev.bind_drawpile_export_source_receipt(uuid,jsonb)',
      'EXECUTE'
    )
    OR NOT pg_catalog.has_function_privilege(
      'rockdev_api', 'rockdev.request_drawpile_export(uuid,uuid)', 'EXECUTE'
    )
    OR NOT pg_catalog.has_function_privilege(
      'rockdev_api', 'rockdev.drawpile_route_layer_name(text,text)', 'EXECUTE'
    )
  ) THEN
    RAISE EXCEPTION 'rockdev_api conditional grants are incomplete';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_mergin_worker'
  ) AND (
    NOT pg_catalog.has_schema_privilege('rockdev_mergin_worker', 'rockdev', 'USAGE')
    OR NOT pg_catalog.has_table_privilege(
      'rockdev_mergin_worker', 'rockdev.intake_batches', 'SELECT,INSERT,UPDATE'
    )
    OR NOT pg_catalog.has_column_privilege(
      'rockdev_mergin_worker', 'rockdev.mergin_projects',
      'last_reconciled_version', 'UPDATE'
    )
    OR NOT pg_catalog.has_column_privilege(
      'rockdev_mergin_worker', 'rockdev.mergin_projects',
      'last_changeset_sha256', 'UPDATE'
    )
    OR NOT pg_catalog.has_column_privilege(
      'rockdev_mergin_worker', 'rockdev.mergin_projects',
      'last_reconciled_at', 'UPDATE'
    )
    OR NOT pg_catalog.has_column_privilege(
      'rockdev_mergin_worker', 'rockdev.mergin_projects',
      'last_reconciled_batch_id', 'UPDATE'
    )
    OR NOT pg_catalog.has_function_privilege(
      'rockdev_mergin_worker',
      'rockdev.enqueue_mergin_attachment_import(uuid,uuid,bigint)',
      'EXECUTE'
    )
    OR NOT pg_catalog.has_function_privilege(
      'rockdev_mergin_worker',
      'rockdev.drawpile_route_layer_name(text,text)',
      'EXECUTE'
    )
  ) THEN
    RAISE EXCEPTION 'rockdev_mergin_worker conditional grants are incomplete';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_map_pack_worker'
  ) AND (
    NOT pg_catalog.has_schema_privilege(
      'rockdev_map_pack_worker', 'rockdev', 'USAGE'
    )
    OR pg_catalog.has_schema_privilege(
      'rockdev_map_pack_worker', 'rockdev', 'CREATE'
    )
    OR NOT pg_catalog.has_table_privilege(
      'rockdev_map_pack_worker', 'rockdev.map_pack_requests', 'SELECT'
    )
    OR NOT pg_catalog.has_table_privilege(
      'rockdev_map_pack_worker', 'rockdev.map_pack_outbox_work', 'SELECT'
    )
    OR NOT pg_catalog.has_table_privilege(
      'rockdev_map_pack_worker', 'rockdev.map_pack_status_events', 'SELECT,INSERT'
    )
    OR NOT pg_catalog.has_table_privilege(
      'rockdev_map_pack_worker', 'rockdev.map_pack_publication_intents', 'SELECT,INSERT'
    )
    OR NOT pg_catalog.has_table_privilege(
      'rockdev_map_pack_worker', 'rockdev.map_pack_retention_evidence', 'INSERT'
    )
    OR pg_catalog.has_table_privilege(
      'rockdev_map_pack_worker', 'rockdev.map_pack_requests', 'INSERT,UPDATE,DELETE,TRUNCATE'
    )
    OR pg_catalog.has_table_privilege(
      'rockdev_map_pack_worker', 'rockdev.map_pack_outbox_work', 'INSERT,UPDATE,DELETE,TRUNCATE'
    )
    OR pg_catalog.has_table_privilege(
      'rockdev_map_pack_worker', 'rockdev.map_pack_status_events', 'UPDATE,DELETE,TRUNCATE'
    )
    OR pg_catalog.has_table_privilege(
      'rockdev_map_pack_worker', 'rockdev.map_pack_publication_intents', 'UPDATE,DELETE,TRUNCATE'
    )
    OR pg_catalog.has_table_privilege(
      'rockdev_map_pack_worker', 'rockdev.map_pack_retention_evidence', 'UPDATE,DELETE,TRUNCATE'
    )
  ) THEN
    RAISE EXCEPTION 'rockdev_map_pack_worker conditional grants are incomplete or excessive';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_drawpile_export_worker'
  ) AND (
    NOT pg_catalog.has_schema_privilege(
      'rockdev_drawpile_export_worker', 'rockdev', 'USAGE'
    )
    OR NOT pg_catalog.has_function_privilege(
      'rockdev_drawpile_export_worker',
      'rockdev.claim_next_drawpile_export_freeze(text,integer)',
      'EXECUTE'
    )
    OR NOT pg_catalog.has_function_privilege(
      'rockdev_drawpile_export_worker',
      'rockdev.complete_drawpile_export_verification(uuid,jsonb,jsonb)',
      'EXECUTE'
    )
    OR NOT pg_catalog.has_function_privilege(
      'rockdev_drawpile_export_worker',
      'rockdev.drawpile_export_contribution_snapshot(uuid)',
      'EXECUTE'
    )
    OR EXISTS (
      SELECT 1
      FROM pg_catalog.pg_class AS relation
      JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
      WHERE namespace.nspname = 'rockdev'
        AND relation.relkind IN ('r', 'p')
        AND pg_catalog.has_table_privilege(
          'rockdev_drawpile_export_worker', relation.oid, 'INSERT,UPDATE,DELETE,TRUNCATE'
        )
    )
  ) THEN
    RAISE EXCEPTION 'rockdev_drawpile_export_worker grants exceed the function-only boundary';
  END IF;

  IF to_regclass('rockdev.drawing_export_job_contributions') IS NULL
     OR to_regclass('rockdev.drawing_export_contribution_mappings') IS NULL
     OR to_regprocedure(
       'rockdev.drawpile_export_contribution_snapshot(uuid)'
     ) IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_trigger
       WHERE tgrelid = 'rockdev.drawing_export_jobs'::regclass
         AND tgname = 'rockdev_snapshot_drawpile_export_contributions'
         AND tgenabled <> 'D'
     )
     OR NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_trigger
       WHERE tgrelid = 'rockdev.drawing_export_bundles'::regclass
         AND tgname = 'rockdev_retain_drawpile_export_contribution_mappings'
         AND tgenabled <> 'D'
     ) THEN
    RAISE EXCEPTION 'Drawpile contribution export attribution is incomplete';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_recording_provider'
  ) AND (
    NOT pg_catalog.has_schema_privilege(
      'rockdev_recording_provider', 'rockdev', 'USAGE'
    )
    OR NOT pg_catalog.has_table_privilege(
      'rockdev_recording_provider', 'rockdev.recording_provider_objects', 'SELECT'
    )
    OR EXISTS (
      SELECT 1
      FROM pg_catalog.pg_class AS relation
      JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
      WHERE namespace.nspname = 'rockdev'
        AND relation.relkind IN ('r', 'p', 'v', 'm')
        AND relation.relname <> 'recording_provider_objects'
        AND pg_catalog.has_table_privilege(
          'rockdev_recording_provider', relation.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'
        )
    )
  ) THEN
    RAISE EXCEPTION 'rockdev_recording_provider grants exceed the recording view boundary';
  END IF;
END;
$rockdev_schema_invariants$;

-- The only operator cutover boundary atomically records the cutover and the
-- complete retirement set.  An empty fresh database is still a valid set and
-- exercises the SECURITY DEFINER/grant path without manufacturing legacy
-- provenance.
SET LOCAL ROLE rockdev_operator;
SELECT rockdev.activate_hierarchy_epoch_v2(
  repeat('a', 64), repeat('b', 64), repeat('c', 64), '2025.7.3',
  '10000000-0000-4000-8000-000000000001'::uuid
);
RESET ROLE;

DO $rockdev_hierarchy_cutover_invariants$
BEGIN
  IF (SELECT count(*) FROM rockdev.hierarchy_epoch_cutovers WHERE epoch = 2) <> 1
     OR EXISTS (SELECT 1 FROM rockdev.legacy_place_retirement_ledger) THEN
    RAISE EXCEPTION 'empty hierarchy cutover evidence is inconsistent';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM rockdev.audit_events
    WHERE action = 'rockdev.hierarchy.epoch_v2.activated'
  ) OR NOT EXISTS (
    SELECT 1 FROM rockdev.outbox
    WHERE topic = 'rockdev.hierarchy.epoch_v2.activated'
  ) THEN
    RAISE EXCEPTION 'hierarchy cutover audit/outbox evidence is incomplete';
  END IF;
END;
$rockdev_hierarchy_cutover_invariants$;

-- Legacy detector retirement records an exact empty inventory on a fresh
-- database and closes every epoch-1 append path without deleting provenance.
SET LOCAL ROLE rockdev_operator;
SELECT rockdev.retire_legacy_detector_epoch(
  0, 0, '10000000-0000-4000-8000-000000000001'::uuid,
  'schema invariant retirement'
);
RESET ROLE;

DO $rockdev_legacy_detector_retirement_invariants$
BEGIN
  IF (SELECT count(*) FROM rockdev.legacy_detector_epoch_retirements
      WHERE candidate_epoch = 1 AND run_count = 0 AND candidate_count = 0) <> 1 THEN
    RAISE EXCEPTION 'empty legacy detector retirement evidence is inconsistent';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM rockdev.audit_events
    WHERE action = 'rockdev.detector.legacy_epoch.retired'
      AND target_type = 'rockdev.detector_candidate_epoch'
      AND target_id = '1'
  ) OR NOT EXISTS (
    SELECT 1 FROM rockdev.outbox
    WHERE topic = 'rockdev.detector.legacy_epoch.retired'
  ) THEN
    RAISE EXCEPTION 'legacy detector retirement audit/outbox evidence is incomplete';
  END IF;
END;
$rockdev_legacy_detector_retirement_invariants$;

-- Parse and authorize the exact PostGIS bounds projection used by both the
-- API and the portable-map worker. PostGIS exposes Box3D(geometry), not the
-- nonexistent ST_Box3D(geometry) spelling.
SET LOCAL ROLE rockdev_map_pack_worker;
SELECT public.ST_XMin(public.Box3D(request.bounds)) AS west,
       public.ST_YMin(public.Box3D(request.bounds)) AS south,
       public.ST_XMax(public.Box3D(request.bounds)) AS east,
       public.ST_YMax(public.Box3D(request.bounds)) AS north
FROM rockdev.map_pack_requests AS request
LIMIT 0;
RESET ROLE;

SET LOCAL ROLE rockdev_api;
SELECT public.ST_XMin(public.Box3D(request.bounds)) AS west,
       public.ST_YMin(public.Box3D(request.bounds)) AS south,
       public.ST_XMax(public.Box3D(request.bounds)) AS east,
       public.ST_YMax(public.Box3D(request.bounds)) AS north
FROM rockdev.map_pack_requests AS request
LIMIT 0;
RESET ROLE;

ROLLBACK;
