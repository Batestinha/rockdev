import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, normalize } from "node:path";
import pg from "pg";
import { z } from "zod";

const { Client } = pg;

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
const input = z.object({
  databaseUrlFile: z.string().min(1),
  protectedBackupSha256: Sha256Schema,
  drainedLegacyOfflineEvidenceSha256: Sha256Schema,
  drainedMerginEvidenceSha256: Sha256Schema,
  merginVersion: z.string().trim().min(1).max(120),
  activatedBy: z.string().uuid(),
}).strict().parse({
  databaseUrlFile: process.env.ROCKDEV_DATABASE_URL_FILE,
  protectedBackupSha256: process.env.ROCKDEV_HIERARCHY_PROTECTED_BACKUP_SHA256,
  drainedLegacyOfflineEvidenceSha256:
    process.env.ROCKDEV_HIERARCHY_DRAINED_OFFLINE_EVIDENCE_SHA256,
  drainedMerginEvidenceSha256:
    process.env.ROCKDEV_HIERARCHY_DRAINED_MERGIN_EVIDENCE_SHA256,
  merginVersion: process.env.ROCKDEV_HIERARCHY_MERGIN_VERSION,
  activatedBy: process.env.ROCKDEV_HIERARCHY_ACTIVATED_BY,
});

async function readOwnerDatabaseUrl(path: string): Promise<string> {
  let handle;
  try {
    if (!isAbsolute(path) || normalize(path) !== path) {
      throw new Error("database URL file path must be absolute and normalized");
    }
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 32 || stat.size > 4_096 || (stat.mode & 0o077) !== 0) {
      throw new Error("database URL file must be a private bounded regular file");
    }
    const value = (await handle.readFile("utf8")).replace(/\r?\n$/u, "");
    if (value !== value.trim()) throw new Error("database URL contains surrounding whitespace");
    const parsed = new URL(value);
    if (parsed.protocol !== "postgresql:" || parsed.hostname !== "database" ||
        parsed.port !== "5432" || parsed.pathname !== "/rockdev" ||
        parsed.username !== "rockdev_owner" || parsed.password.length === 0 ||
        parsed.search !== "" || parsed.hash !== "") {
      throw new Error("database URL does not identify the production Rockdev owner boundary");
    }
    return value;
  } catch {
    throw new Error("hierarchy cutover database authority is unavailable or invalid");
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

const client = new Client({
  connectionString: await readOwnerDatabaseUrl(input.databaseUrlFile),
  connectionTimeoutMillis: 5_000,
  application_name: "topomare-rockdev-hierarchy-cutover",
});

try {
  await client.connect();
  const activated = await client.query<{ cutover_id: string }>(`
    SELECT rockdev.activate_hierarchy_epoch_v2(
      $1, $2, $3, $4, $5::uuid
    ) AS cutover_id
  `, [
    input.protectedBackupSha256,
    input.drainedLegacyOfflineEvidenceSha256,
    input.drainedMerginEvidenceSha256,
    input.merginVersion,
    input.activatedBy,
  ]);
  const cutoverId = activated.rows[0]?.cutover_id;
  if (!cutoverId) throw new Error("hierarchy activation returned no cutover identifier");
  const verified = await client.query<{
    epoch: number;
    activated_at: Date;
    legacy_site_count: string;
    legacy_boulder_count: string;
  }>(`
    SELECT cutover.epoch, cutover.activated_at,
           count(*) FILTER (WHERE ledger.entity_kind = 'SITE')::text AS legacy_site_count,
           count(*) FILTER (WHERE ledger.entity_kind = 'BOULDER')::text AS legacy_boulder_count
    FROM rockdev.hierarchy_epoch_cutovers AS cutover
    LEFT JOIN rockdev.legacy_place_retirement_ledger AS ledger
      ON ledger.cutover_id = cutover.id
    WHERE cutover.id = $1
    GROUP BY cutover.id
  `, [cutoverId]);
  const evidence = verified.rows[0];
  if (!evidence || evidence.epoch !== 2) {
    throw new Error("hierarchy activation could not be verified");
  }
  process.stdout.write(`${JSON.stringify({
    schemaVersion: 1,
    status: "activated",
    cutoverId,
    epoch: evidence.epoch,
    activatedAt: evidence.activated_at.toISOString(),
    legacySiteCount: Number(evidence.legacy_site_count),
    legacyBoulderCount: Number(evidence.legacy_boulder_count),
  })}\n`);
} finally {
  await client.end().catch(() => undefined);
}
