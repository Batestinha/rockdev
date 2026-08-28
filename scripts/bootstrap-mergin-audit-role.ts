import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import pg from "pg";
import { z } from "zod";
import { MerginCeAuditDatabaseCredentialSchema } from "./lib/mergin-provisioning.js";

const { Client } = pg;
const ROLE = "rockdev_mergin_ce_audit";
const PasswordSchema = z
  .string()
  .min(32)
  .max(4096)
  .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value), "password contains control bytes");

async function readPrivate(path: string): Promise<string> {
  if (!isAbsolute(path)) throw new Error("Mergin audit bootstrap secret path must be absolute");
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    if (
      !metadata.isFile() ||
      (metadata.mode & 0o7777) !== 0o600 ||
      metadata.size < 1 ||
      metadata.size > 16 * 1024
    ) {
      throw new Error("Mergin audit bootstrap secret must be a bounded mode-0600 regular file");
    }
    return (await handle.readFile("utf8")).trim();
  } finally {
    await handle.close();
  }
}

const ownerPasswordFile = process.env.ROCKDEV_MERGIN_OWNER_DATABASE_PASSWORD_FILE;
const auditCredentialFile = process.env.ROCKDEV_MERGIN_CE_AUDIT_DATABASE_CREDENTIAL_FILE;
if (!ownerPasswordFile || !auditCredentialFile) {
  throw new Error("Mergin audit bootstrap secret environment is incomplete");
}
const ownerPassword = PasswordSchema.parse(await readPrivate(ownerPasswordFile));
const auditCredential = MerginCeAuditDatabaseCredentialSchema.parse(
  JSON.parse(await readPrivate(auditCredentialFile)),
);
const auditUrl = new URL(auditCredential.databaseUrl);
let auditPassword: string;
try {
  auditPassword = PasswordSchema.parse(decodeURIComponent(auditUrl.password));
} catch {
  throw new Error("Mergin audit database credential password is invalid");
}
if (
  auditCredential.expectedDatabase !== "mergin" ||
  auditCredential.expectedUser !== ROLE ||
  auditCredential.expectedServerHostname !== "mergin-database" ||
  auditCredential.expectedServerPort !== 5432 ||
  !["postgres:", "postgresql:"].includes(auditUrl.protocol) ||
  decodeURIComponent(auditUrl.username) !== ROLE ||
  auditUrl.hostname !== "mergin-database" ||
  Number(auditUrl.port || "5432") !== 5432 ||
  decodeURIComponent(auditUrl.pathname.slice(1)) !== "mergin" ||
  auditUrl.search.length > 0 ||
  auditUrl.hash.length > 0
) {
  throw new Error("Mergin audit database credential endpoint is not exact");
}

const ownerUrl = new URL("postgresql://mergin@mergin-database:5432/mergin");
ownerUrl.password = ownerPassword;
const client = new Client({ connectionString: ownerUrl.toString() });
try {
  await client.connect();
  const identity = await client.query<{ current_user: string; current_database: string }>(
    "SELECT current_user, current_database() AS current_database",
  );
  if (
    identity.rows.length !== 1 ||
    identity.rows[0]?.current_user !== "mergin" ||
    identity.rows[0].current_database !== "mergin"
  ) {
    throw new Error("Mergin audit bootstrap connected with the wrong authority");
  }
  await client.query("SELECT pg_advisory_lock(hashtext('rockdev-mergin-ce-audit-role-v1'))");
  await client.query(
    `DO $role$ BEGIN
       IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = '${ROLE}') THEN
         CREATE ROLE ${ROLE} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE
           NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 2;
       END IF;
     END $role$`,
  );
  const memberships = await client.query(
    `SELECT 1
     FROM pg_catalog.pg_auth_members AS membership
     JOIN pg_catalog.pg_roles AS role ON role.oid = membership.member
     JOIN pg_catalog.pg_roles AS parent ON parent.oid = membership.roleid
     WHERE role.rolname = $1 OR parent.rolname = $1
     LIMIT 1`,
    [ROLE],
  );
  if (memberships.rowCount !== 0) {
    throw new Error("Mergin audit role has an unexpected membership");
  }
  const alterRole = await client.query<{ sql: string }>(
    "SELECT format('ALTER ROLE %I LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 2 VALID UNTIL %L PASSWORD %L', $1::text, 'infinity', $2::text) AS sql",
    [ROLE, auditPassword],
  );
  await client.query(alterRole.rows[0]!.sql);
  await client.query(`ALTER ROLE ${ROLE} RESET ALL`);
  await client.query(`ALTER ROLE ${ROLE} SET default_transaction_read_only = on`);
  await client.query("REVOKE CREATE, TEMPORARY ON DATABASE mergin FROM PUBLIC");
  await client.query("REVOKE CREATE ON SCHEMA public FROM PUBLIC");
  await client.query(`REVOKE ALL PRIVILEGES ON DATABASE mergin FROM ${ROLE}`);
  await client.query(`GRANT CONNECT ON DATABASE mergin TO ${ROLE}`);
  await client.query(`REVOKE ALL PRIVILEGES ON SCHEMA public FROM ${ROLE}`);
  await client.query(`GRANT USAGE ON SCHEMA public TO ${ROLE}`);
  await client.query(`REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM ${ROLE}`);
  await client.query(`REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM ${ROLE}`);
  const columnRevocations = await client.query<{ sql: string }>(
    `SELECT format(
       'REVOKE SELECT (%I), INSERT (%I), UPDATE (%I), REFERENCES (%I) ON TABLE %I.%I FROM %I',
       attribute.attname, attribute.attname, attribute.attname, attribute.attname,
       namespace.nspname, relation.relname, $1::text
     ) AS sql
     FROM pg_catalog.pg_class AS relation
     JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
     JOIN pg_catalog.pg_attribute AS attribute ON attribute.attrelid = relation.oid
     WHERE namespace.nspname = 'public'
       AND relation.relkind IN ('r', 'p', 'v', 'm', 'f')
       AND attribute.attnum > 0 AND NOT attribute.attisdropped
     ORDER BY relation.relname, attribute.attnum`,
    [ROLE],
  );
  for (const revocation of columnRevocations.rows) await client.query(revocation.sql);
  await client.query(
    `GRANT SELECT (
       id, username, email, active, is_admin, inactive_since, registration_date
     ) ON TABLE public."user" TO ${ROLE}`,
  );
  await client.query(
    `GRANT SELECT (
       id, name, workspace_id, creator_id, created, updated, latest_version, public,
       removed_at, removed_by, locked_until, storage_params
     ) ON TABLE public.project TO ${ROLE}`,
  );
  await client.query(
    `GRANT SELECT (project_id, user_id, role)
     ON TABLE public.project_member TO ${ROLE}`,
  );
  process.stdout.write(`${JSON.stringify({
    schemaVersion: "rockdev.mergin-ce-audit-role-bootstrap.v1",
    role: ROLE,
    status: "applied",
  })}\n`);
} finally {
  await client.query(
    "SELECT pg_advisory_unlock(hashtext('rockdev-mergin-ce-audit-role-v1'))",
  ).catch(() => undefined);
  await client.end().catch(() => undefined);
}
