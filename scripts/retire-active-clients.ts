import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, normalize } from "node:path";
import pg from "pg";
import { z } from "zod";

const sha256 = z.string().regex(/^[a-f0-9]{64}$/u);
const manifestSchema = z.object({
  retirementId: z.string().uuid(),
  activatedBy: z.string().uuid(),
  reason: z.string().trim().min(1).max(2_000),
  evidence: z.object({
    schemaVersion: z.literal(1),
    contract: z.literal("topomare.rockdev.active-client-retirement.v1"),
    ingressClosed: z.literal(true),
    browserQueuesAcknowledged: z.literal(true),
    backupManifestSha256: sha256,
    drainedWorkEvidenceSha256: sha256,
    acceptedFieldV3EvidenceSha256: sha256,
    rejectedRetiredFieldsEvidenceSha256: sha256,
    releaseManifestSha256: sha256,
  }).strict(),
}).strict();

// Image-only operator entry point. No file contents or database credentials are
// included in error output, and inspection is the default operation.
async function privateText(file: string | undefined, maximum: number): Promise<string> {
  if (!file || !isAbsolute(file) || normalize(file) !== file) throw new Error("A normalized absolute private file path is required");
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.size < 1 || before.size > maximum || (before.mode & 0o077) !== 0) {
      throw new Error("Operator input must be a private bounded regular file");
    }
    const buffer = Buffer.alloc(maximum + 1);
    let length = 0;
    while (length <= maximum) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    const after = await handle.stat();
    if (length !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) {
      throw new Error("Operator input changed while being read");
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, length));
  } finally {
    await handle.close();
  }
}

const mode = z.enum(["inspect", "activate"]).parse(process.argv[2] ?? "inspect");
if (process.argv.length > 3) throw new Error("Usage: retire-active-clients.ts [inspect|activate]");
const manifest = mode === "activate"
  ? manifestSchema.parse(JSON.parse(await privateText(process.env.ROCKDEV_ACTIVE_CLIENT_RETIREMENT_FILE, 16_384)))
  : null;
let databaseUrl: string;
try {
  databaseUrl = (await privateText(process.env.ROCKDEV_DATABASE_URL_FILE, 4_096)).replace(/\r?\n$/u, "");
  const parsed = new URL(databaseUrl);
  if (databaseUrl !== databaseUrl.trim() || parsed.protocol !== "postgresql:" || parsed.hostname !== "database"
    || parsed.port !== "5432" || parsed.pathname !== "/rockdev" || parsed.username !== "rockdev_owner"
    || parsed.password.length === 0 || parsed.search !== "" || parsed.hash !== "") throw new Error();
} catch {
  throw new Error("Active client retirement database authority is unavailable or invalid");
}
const client = new pg.Client({ connectionString: databaseUrl, connectionTimeoutMillis: 5_000,
  statement_timeout: 15_000, query_timeout: 20_000, application_name: "topomare-rockdev-active-client-retirement" });
try {
  await client.connect();
  await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
  await client.query("SET LOCAL ROLE rockdev_operator");
  await client.query("SET LOCAL lock_timeout = '2s'");
  let retirementId: string | null = null;
  if (manifest) {
    const result = await client.query<{ id: string }>(
      "SELECT rockdev.activate_active_client_retirement($1,$2,$3,$4) AS id",
      [manifest.retirementId, manifest.activatedBy, manifest.reason, manifest.evidence],
    );
    retirementId = result.rows[0]?.id ?? null;
    if (retirementId !== manifest.retirementId) throw new Error("Cutoff returned an unexpected identity");
  }
  const readiness = (await client.query<{ value: Record<string, unknown> }>(
    "SELECT rockdev.active_client_retirement_readiness() AS value",
  )).rows[0]?.value;
  const retirement = (await client.query(
    "SELECT id,client_epoch,evidence_sha256,activated_by,activated_at FROM rockdev.active_client_retirements WHERE client_epoch=2",
  )).rows[0] ?? null;
  if (!readiness || (manifest && retirement?.id !== retirementId)) throw new Error("Cutoff inspection returned incomplete evidence");
  await client.query("COMMIT");
  process.stdout.write(`${JSON.stringify({ schemaVersion:1, mode, retirement, readiness })}\n`);
} catch (error) {
  await client.query("ROLLBACK").catch(() => undefined);
  throw error;
} finally {
  await client.end().catch(() => undefined);
}
