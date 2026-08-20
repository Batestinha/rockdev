\set ON_ERROR_STOP on

BEGIN;

DO $rockdev_schema_invariants$
DECLARE
  cross_schema_foreign_keys text;
  membership_user_attnum smallint;
BEGIN
  IF to_regnamespace('rockdev') IS NULL
     OR to_regclass('rockdev.development_sites') IS NULL
     OR to_regclass('rockdev.boulders') IS NULL
     OR to_regclass('rockdev.protected_photos') IS NULL
     OR to_regclass('rockdev.audit_events') IS NULL THEN
    RAISE EXCEPTION 'fresh Rockdev core schema is incomplete';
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
    OR NOT pg_catalog.has_function_privilege(
      'rockdev_api', 'rockdev.start_topo(uuid,uuid,text)', 'EXECUTE'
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
    OR NOT pg_catalog.has_function_privilege(
      'rockdev_mergin_worker',
      'rockdev.enqueue_mergin_attachment_import(uuid,uuid,bigint)',
      'EXECUTE'
    )
  ) THEN
    RAISE EXCEPTION 'rockdev_mergin_worker conditional grants are incomplete';
  END IF;
END;
$rockdev_schema_invariants$;

ROLLBACK;
