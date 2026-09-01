import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import pg from "pg";
import { z } from "zod";

const { Client } = pg;
const PasswordSchema = z.string().regex(/^[A-Za-z0-9._~-]{32,255}$/u);
const roles = [
  "rockdev_api",
  "rockdev_operator",
  "rockdev_media_retention_worker",
  "rockdev_map_pack_worker",
  "rockdev_mergin_worker",
  "rockdev_mergin_attachment_worker",
  "rockdev_drawpile_worker",
  "rockdev_drawpile_export_worker",
  "rockdev_recording_provider",
] as const;
const roleConnectionLimits: Readonly<Record<(typeof roles)[number], number>> = {
  rockdev_api: 16,
  rockdev_operator: 2,
  rockdev_media_retention_worker: 4,
  rockdev_map_pack_worker: 2,
  rockdev_mergin_worker: 4,
  rockdev_mergin_attachment_worker: 4,
  rockdev_drawpile_worker: 4,
  rockdev_drawpile_export_worker: 4,
  rockdev_recording_provider: 2,
};

async function readPrivate(path: string): Promise<string> {
  if (!isAbsolute(path)) throw new Error("database role secret path must be absolute");
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 32 || stat.size > 4096 || (stat.mode & 0o077) !== 0) {
      throw new Error("database role secret is not a private bounded file");
    }
    return (await handle.readFile("utf8")).trim();
  } finally {
    await handle.close();
  }
}

const ownerUrlFile = process.env.ROCKDEV_OWNER_DATABASE_URL_FILE;
const passwordRoot = process.env.ROCKDEV_ROLE_PASSWORD_ROOT;
if (!ownerUrlFile || !passwordRoot || !isAbsolute(passwordRoot)) {
  throw new Error("ROCKDEV_OWNER_DATABASE_URL_FILE and ROCKDEV_ROLE_PASSWORD_ROOT are required");
}
const ownerUrl = new URL(await readPrivate(ownerUrlFile));
if (
  ownerUrl.protocol !== "postgresql:" || ownerUrl.username !== "rockdev_owner" ||
  ownerUrl.hostname !== "database" || ownerUrl.port !== "5432" ||
  ownerUrl.pathname !== "/rockdev" || ownerUrl.search || ownerUrl.hash
) {
  throw new Error("database role bootstrap requires the exact internal Rockdev owner URL");
}

const client = new Client({ connectionString: ownerUrl.toString() });
try {
  await client.connect();
  const identity = await client.query<{ current_user: string; current_database: string }>(
    "SELECT current_user, current_database() AS current_database",
  );
  if (identity.rows[0]?.current_user !== "rockdev_owner" || identity.rows[0]?.current_database !== "rockdev") {
    throw new Error("database role bootstrap connected with the wrong authority");
  }
  await client.query("SELECT pg_advisory_lock(hashtext('rockdev-role-bootstrap'))");
  await client.query("REVOKE CONNECT, CREATE, TEMPORARY ON DATABASE rockdev FROM PUBLIC");
  for (const role of roles) {
    const password = PasswordSchema.parse(await readPrivate(join(passwordRoot, role)));
    await client.query(
      `DO $role$ BEGIN
         IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${role}') THEN
           CREATE ROLE ${role} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
         END IF;
       END $role$`,
    );
    const statement = await client.query<{ sql: string }>(
      "SELECT format('ALTER ROLE %I LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT %s VALID UNTIL %L PASSWORD %L', $1::text, $2::integer, 'infinity', $3::text) AS sql",
      [role, roleConnectionLimits[role], password],
    );
    await client.query(statement.rows[0]!.sql);
    const reset = await client.query<{ sql: string }>(
      "SELECT format('ALTER ROLE %I RESET ALL', $1::text) AS sql",
      [role],
    );
    await client.query(reset.rows[0]!.sql);
    await client.query(`GRANT CONNECT ON DATABASE rockdev TO ${role}`);
  }
} finally {
  await client.query("SELECT pg_advisory_unlock(hashtext('rockdev-role-bootstrap'))").catch(() => undefined);
  await client.end().catch(() => undefined);
}
