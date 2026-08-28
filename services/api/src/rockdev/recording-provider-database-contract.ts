import type { Pool } from "pg";
import { z } from "zod";

const RoleSchema = z.object({
  role_name: z.literal("rockdev_recording_provider"),
  can_login: z.literal(true),
  inherits: z.literal(false),
  is_superuser: z.literal(false),
  can_create_role: z.literal(false),
  can_create_database: z.literal(false),
  can_replicate: z.literal(false),
  bypasses_rls: z.literal(false),
  connection_limit: z.literal(2),
  can_connect: z.literal(true),
  can_create: z.literal(false),
  can_temporary: z.literal(false),
  has_memberships: z.literal(false),
}).strict();

export async function assertRecordingProviderDatabaseContract(pool: Pool): Promise<void> {
  const role = await pool.query(`
    SELECT role.rolname AS role_name, role.rolcanlogin AS can_login,
           role.rolinherit AS inherits, role.rolsuper AS is_superuser,
           role.rolcreaterole AS can_create_role,
           role.rolcreatedb AS can_create_database,
           role.rolreplication AS can_replicate,
           role.rolbypassrls AS bypasses_rls,
           role.rolconnlimit AS connection_limit,
           has_database_privilege(current_user, current_database(), 'CONNECT') AS can_connect,
           has_database_privilege(current_user, current_database(), 'CREATE') AS can_create,
           has_database_privilege(current_user, current_database(), 'TEMP') AS can_temporary,
           EXISTS (
             SELECT 1 FROM pg_catalog.pg_auth_members AS membership
             WHERE membership.member = role.oid OR membership.roleid = role.oid
           ) AS has_memberships
    FROM pg_catalog.pg_roles AS role WHERE role.rolname = current_user
  `);
  RoleSchema.parse(role.rows[0]);
  const privileges = await pool.query<{ object_name: string; privilege: string }>(`
    SELECT namespace.nspname || '.' || relation.relname AS object_name,
           privilege.name AS privilege
    FROM pg_catalog.pg_class AS relation
    JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
    CROSS JOIN unnest(ARRAY[
      'SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'
    ]::text[]) AS privilege(name)
    WHERE namespace.nspname = 'rockdev'
      AND relation.relkind IN ('r','p','v','m','f')
      AND has_table_privilege(current_user, relation.oid, privilege.name)
    ORDER BY object_name, privilege.name
  `);
  if (
    privileges.rows.length !== 1 ||
    privileges.rows[0]?.object_name !== "rockdev.recording_provider_objects" ||
    privileges.rows[0]?.privilege !== "SELECT"
  ) {
    throw new Error("recording-provider database privileges differ from the contract");
  }
}
