import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, normalize } from "node:path";
import pg from "pg";
import { z } from "zod";

const { Client } = pg;

const input = z.object({
  databaseUrlFile: z.string().min(1),
  expectedRunCount: z.coerce.number().int().nonnegative(),
  expectedCandidateCount: z.coerce.number().int().nonnegative(),
  retiredBy: z.string().uuid(),
  reason: z.string().trim().min(1).max(2_000),
}).strict().parse({
  databaseUrlFile: process.env.ROCKDEV_DATABASE_URL_FILE,
  expectedRunCount: process.env.ROCKDEV_LEGACY_DETECTOR_EXPECTED_RUN_COUNT,
  expectedCandidateCount: process.env.ROCKDEV_LEGACY_DETECTOR_EXPECTED_CANDIDATE_COUNT,
  retiredBy: process.env.ROCKDEV_LEGACY_DETECTOR_RETIRED_BY,
  reason: process.env.ROCKDEV_LEGACY_DETECTOR_RETIREMENT_REASON,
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
    throw new Error("legacy detector retirement database authority is unavailable or invalid");
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

const client = new Client({
  connectionString: await readOwnerDatabaseUrl(input.databaseUrlFile),
  connectionTimeoutMillis: 5_000,
  application_name: "topomare-rockdev-legacy-detector-retirement",
});

try {
  await client.connect();
  const retired = await client.query<{ retirement_id: string }>(`
    SELECT rockdev.retire_legacy_detector_epoch(
      $1, $2, $3::uuid, $4
    ) AS retirement_id
  `, [
    input.expectedRunCount,
    input.expectedCandidateCount,
    input.retiredBy,
    input.reason,
  ]);
  const retirementId = retired.rows[0]?.retirement_id;
  if (!retirementId) throw new Error("legacy detector retirement returned no identifier");
  const verified = await client.query<{
    candidate_epoch: number;
    run_count: number;
    candidate_count: number;
    retirement_manifest_sha256: string;
    retired_at: Date;
  }>(`
    SELECT candidate_epoch, run_count, candidate_count,
           retirement_manifest_sha256, retired_at
    FROM rockdev.legacy_detector_epoch_retirements
    WHERE id = $1
  `, [retirementId]);
  const evidence = verified.rows[0];
  if (!evidence || evidence.candidate_epoch !== 1 ||
      evidence.run_count !== input.expectedRunCount ||
      evidence.candidate_count !== input.expectedCandidateCount) {
    throw new Error("legacy detector retirement could not be verified");
  }
  process.stdout.write(`${JSON.stringify({
    schemaVersion: 1,
    status: "retired",
    retirementId,
    candidateEpoch: evidence.candidate_epoch,
    runCount: evidence.run_count,
    candidateCount: evidence.candidate_count,
    retirementManifestSha256: evidence.retirement_manifest_sha256,
    retiredAt: evidence.retired_at.toISOString(),
  })}\n`);
} finally {
  await client.end().catch(() => undefined);
}
