import { z } from "zod";

export const ProductionReadinessSnapshotSchema = z.object({
  role_name: z.literal("rockdev_api"),
  database_name: z.literal("rockdev"),
  can_login: z.literal(true),
  inherits: z.literal(false),
  is_superuser: z.literal(false),
  can_create_role: z.literal(false),
  can_create_database: z.literal(false),
  can_replicate: z.literal(false),
  bypasses_rls: z.literal(false),
  connection_limit: z.literal(16),
  credential_valid_without_expiry: z.literal(true),
  has_role_settings: z.literal(false),
  has_memberships: z.literal(false),
  can_connect_database: z.literal(true),
  can_create_in_database: z.literal(false),
  can_create_temporary: z.literal(false),
  can_use_schema: z.literal(true),
  can_create_in_schema: z.literal(false),
  owns_database_object: z.literal(false),
  required_schema_present: z.literal(true),
  forbidden_authority_schema_present: z.literal(false),
  mergin_source_reconciliation_backlog: z.number().int().nonnegative(),
  drawpile_export_publication_backlog: z.number().int().nonnegative(),
  map_pack_queued_or_building: z.number().int().nonnegative(),
}).strict();

export type ProductionReadinessSnapshot = z.infer<
  typeof ProductionReadinessSnapshotSchema
>;

export const PRODUCTION_READINESS_QUERY = `
  SELECT
    current_user AS role_name,
    current_database() AS database_name,
    role.rolcanlogin AS can_login,
    role.rolinherit AS inherits,
    role.rolsuper AS is_superuser,
    role.rolcreaterole AS can_create_role,
    role.rolcreatedb AS can_create_database,
    role.rolreplication AS can_replicate,
    role.rolbypassrls AS bypasses_rls,
    role.rolconnlimit AS connection_limit,
    (
      role.rolvaliduntil IS NULL
      OR role.rolvaliduntil = 'infinity'::timestamptz
    ) AS credential_valid_without_expiry,
    role.rolconfig IS NOT NULL AS has_role_settings,
    EXISTS (
      SELECT 1
      FROM pg_catalog.pg_auth_members AS membership
      WHERE membership.member = role.oid OR membership.roleid = role.oid
    ) AS has_memberships,
    pg_catalog.has_database_privilege(
      current_user, current_database(), 'CONNECT'
    ) AS can_connect_database,
    pg_catalog.has_database_privilege(
      current_user, current_database(), 'CREATE'
    ) AS can_create_in_database,
    pg_catalog.has_database_privilege(
      current_user, current_database(), 'TEMP'
    ) AS can_create_temporary,
    pg_catalog.has_schema_privilege(
      current_user, 'rockdev', 'USAGE'
    ) AS can_use_schema,
    pg_catalog.has_schema_privilege(
      current_user, 'rockdev', 'CREATE'
    ) AS can_create_in_schema,
    EXISTS (
      SELECT 1 FROM pg_catalog.pg_database AS database_object
      WHERE database_object.datdba = role.oid
      UNION ALL
      SELECT 1 FROM pg_catalog.pg_namespace AS namespace_object
      WHERE namespace_object.nspowner = role.oid
      UNION ALL
      SELECT 1 FROM pg_catalog.pg_class AS relation_object
      WHERE relation_object.relowner = role.oid
      UNION ALL
      SELECT 1 FROM pg_catalog.pg_proc AS function_object
      WHERE function_object.proowner = role.oid
    ) AS owns_database_object,
    to_regclass('rockdev.schema_migrations') IS NOT NULL
      AND to_regclass('rockdev.mergin_attachment_imports') IS NOT NULL
      AND to_regclass('rockdev.drawing_export_jobs') IS NOT NULL
      AND to_regclass('rockdev.drawpile_export_source_publications') IS NOT NULL
      AND to_regclass('rockdev.discovery_sources') IS NOT NULL
      AND to_regclass('rockdev.discovery_effective_candidates') IS NOT NULL
      AND to_regclass('rockdev.discovery_context_assessments') IS NOT NULL
      AND to_regclass('rockdev.discovery_context_epochs') IS NOT NULL
      AND to_regclass('rockdev.geographic_search_entries') IS NOT NULL
      AS required_schema_present,
    EXISTS (
      SELECT 1 FROM pg_catalog.pg_namespace AS namespace
      WHERE namespace.nspname IN ('iam', 'catalog', 'audit', 'platform')
    ) AS forbidden_authority_schema_present,
    (
      SELECT count(*)::integer
      FROM rockdev.mergin_attachment_imports AS attachment
      WHERE attachment.state NOT IN ('STALE', 'QUARANTINED', 'COMPLETED')
        AND attachment.gateway_request IS NOT NULL
        AND attachment.source_gateway_receipt IS NULL
    ) AS mergin_source_reconciliation_backlog,
    (
      SELECT count(*)::integer
      FROM rockdev.drawing_export_jobs AS export_job
      WHERE export_job.state = 'SUCCEEDED'
        AND NOT EXISTS (
          SELECT 1
          FROM rockdev.drawing_export_bundles AS bundle
          JOIN rockdev.drawing_export_artifacts AS artifact
            ON artifact.bundle_id = bundle.id AND artifact.kind = 'PNG'
          JOIN rockdev.drawpile_export_source_publications AS publication
            ON publication.export_artifact_id = artifact.id
          WHERE bundle.export_job_id = export_job.id
            AND publication.source_receipt IS NOT NULL
        )
    ) AS drawpile_export_publication_backlog,
    (
      SELECT count(*)::integer FROM rockdev.national_map_pack_work AS work
      JOIN rockdev.national_map_pack_requests AS request ON request.id=work.pack_id
      WHERE request.plan->>'schemaVersion'='4' AND work.state IN ('QUEUED', 'BUILDING')
    ) AS map_pack_queued_or_building
  FROM pg_catalog.pg_roles AS role
  WHERE role.rolname = current_user
`;

export function productionReadinessBacklogBlockers(
  snapshot: ProductionReadinessSnapshot,
): string[] {
  const blockers: string[] = [];
  if (snapshot.mergin_source_reconciliation_backlog > 0) {
    blockers.push("mergin_source_reconciliation_backlog");
  }
  if (snapshot.drawpile_export_publication_backlog > 0) {
    blockers.push("drawpile_export_publication_backlog");
  }
  return blockers;
}

export function mapPackCutoverBlockers(
  snapshot: ProductionReadinessSnapshot,
  required: boolean,
): string[] {
  return required && snapshot.map_pack_queued_or_building > 0
    ? ["map_pack_queued_or_building"]
    : [];
}

export function migrationLedgerBlockers(
  expected: ReadonlyMap<string, string>,
  actual: ReadonlyMap<string, string>,
): string[] {
  const blockers: string[] = [];
  const remaining = new Map(actual);
  for (const [version, sha256] of expected) {
    const recorded = remaining.get(version);
    if (recorded === undefined) blockers.push(`migration_missing:${version}`);
    else if (recorded !== sha256) blockers.push(`migration_hash_mismatch:${version}`);
    remaining.delete(version);
  }
  for (const version of [...remaining.keys()].sort()) {
    blockers.push(`migration_unknown:${version}`);
  }
  return blockers;
}
