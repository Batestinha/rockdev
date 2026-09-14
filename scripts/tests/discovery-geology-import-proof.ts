import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { performance } from "node:perf_hooks";
import { getHeapStatistics } from "node:v8";
import pg from "pg";
import { resolveGeologicalGate, type GeologicalAssessment } from "@topomare/rockdev-contracts";
import { importDiscoveryGeologySnapshot } from "../../services/api/src/rockdev/discovery-geology-import.js";
import { discoveryDatabaseFixture } from "../../services/api/test/discovery-database-fixture.js";
// Load the real installer's dependency graph as well: an isolated importer-only
// process would understate the operator's Node/Zod/driver startup footprint.
import { installationFailure } from "../install-discovery-data.js";

const args = process.argv.slice(2);
if (args.length !== 2 || !args.every(isAbsolute)) throw new Error("Supply absolute packet and receipt paths");
const [packetPath, receiptPath] = args as [string, string];
const databaseFile = process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE ?? "/tmp/rockdev-discovery-test/database-url";
const startedAt = new Date().toISOString(), started = performance.now();

async function resources() {
  const cgroup = (await readFile("/proc/self/cgroup", "utf8")).split("\n").find(line => line.startsWith("0::"))?.slice(3);
  assert(cgroup, "cgroup v2 accounting is required");
  const directory = join("/sys/fs/cgroup", cgroup);
  const read = async (name: string) => (await readFile(join(directory, name), "utf8")).trim();
  return {
    memoryPeakBytes: Number(await read("memory.peak")), memoryMaxBytes: Number(await read("memory.max")),
    memorySwapMaxBytes: Number(await read("memory.swap.max")), memoryEvents: await read("memory.events"),
    cpuMax: await read("cpu.max"), nodeMaxRssKiB: process.resourceUsage().maxRSS,
    nodeHeapLimitBytes: getHeapStatistics().heap_size_limit,
  };
}

// This reproduces boundedJson's file lifetime and JSON allocation, while also
// binding the measured attempt to exact public source bytes.
async function loadPacket() {
  const file = await open(packetPath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await file.stat();
    assert(before.isFile() && before.size > 0 && before.size <= 32 * 1024 ** 2);
    const bytes = await file.readFile(), after = await file.stat();
    assert.equal(before.size, after.size); assert.equal(before.mtimeMs, after.mtimeMs); assert.equal(before.ino, after.ino);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    return { raw: JSON.parse(bytes.toString("utf8")) as unknown, byteSize: before.size, sha256 };
  } finally { await file.close(); }
}

async function main() {
  const limits = await resources();
  assert.equal(limits.memoryMaxBytes, 512 * 1024 ** 2, "qualify the current production installer memory limit");
  assert.equal(limits.memorySwapMaxBytes, 0);
  const [quota, period] = limits.cpuMax.split(" ").map(Number); assert.equal(quota, period);
  assert.equal(typeof installationFailure, "function");
  const readStarted = performance.now(), loaded = await loadPacket();
  const packetReadParseSeconds = (performance.now() - readStarted) / 1000;
  // These identities are read only for SQL verification; the importer performs
  // the authoritative complete schema validation from the original raw object.
  const identity = loaded.raw as { snapshotId: string; sourceId: string; sourceSha256: string; units: unknown[] };
  assert.equal(identity.units.length, 2208, "use the complete mainland source packet");
  const details: Record<string, unknown> = {};
  await discoveryDatabaseFixture(databaseFile, async (client, pool) => {
    await client.query("SET LOCAL statement_timeout='600s'");
    await client.query("SET LOCAL lock_timeout='30s'");
    const initial = (await client.query<{ count: string }>("SELECT count(*) FROM rockdev.geology_snapshots WHERE source_id=$1", [identity.sourceId])).rows[0]!;
    assert.equal(initial.count, "0", "proof source must not already be installed");
    const epochBefore = (await client.query<{ epoch: string }>("SELECT max(epoch)::text epoch FROM rockdev.discovery_context_epochs")).rows[0]!.epoch;
    const importStarted = performance.now();
    const imported = await importDiscoveryGeologySnapshot(pool, loaded.raw, null);
    const importSeconds = (performance.now() - importStarted) / 1000;
    assert.equal(imported.replayed, false); assert.equal(imported.active, true); assert.equal(imported.units, 2208);
    assert(BigInt(imported.contextEpoch) > BigInt(epochBefore));
    const counts = (await client.query<{ units: string; valid: string }>(`
      SELECT count(*)::text units, count(*) FILTER(WHERE ST_IsValid(geometry) AND NOT ST_IsEmpty(geometry))::text valid
      FROM rockdev.geology_units WHERE snapshot_id=$1`, [identity.snapshotId])).rows[0]!;
    assert.equal(counts.units, "2208"); assert.equal(counts.valid, "2208");
    let noVeto = 0;
    for (let offset = 0; offset < 2208; offset += 128) {
      const rows = (await client.query<{ assessment: GeologicalAssessment }>(`
        SELECT properties->'assessment' assessment FROM rockdev.geology_units
        WHERE snapshot_id=$1 ORDER BY unit_id LIMIT 128 OFFSET $2`, [identity.snapshotId, offset])).rows;
      for (const row of rows) { assert.equal(resolveGeologicalGate(row.assessment).decision, "NO_VETO"); noVeto++; }
    }
    assert.equal(noVeto, 2208);
    const snapshot = (await client.query<{ active: boolean; source_sha256: string; packetSha256: string }>(`
      SELECT active, source_sha256, metadata->>'packetSha256' "packetSha256"
      FROM rockdev.geology_snapshots WHERE snapshot_id=$1`, [identity.snapshotId])).rows[0]!;
    assert.equal(snapshot.active, true); assert.equal(snapshot.source_sha256, identity.sourceSha256);
    assert.match(snapshot.packetSha256, /^[0-9a-f]{64}$/u);
    const events = (await client.query<{ count: string }>(`
      SELECT count(*)::text FROM rockdev.discovery_context_epochs WHERE source_kind='GEOLOGY' AND source_id=$1`, [identity.snapshotId])).rows[0]!.count;
    assert.equal(events, "1", "inactive unit loading must emit only one activation epoch");
    const replayStarted = performance.now();
    const replayed = await importDiscoveryGeologySnapshot(pool, loaded.raw, null);
    const replaySeconds = (performance.now() - replayStarted) / 1000;
    assert.deepEqual(replayed, { ...imported, replayed: true });
    const afterReplay = (await client.query<{ units: string; snapshots: string; events: string }>(`
      SELECT (SELECT count(*) FROM rockdev.geology_units WHERE snapshot_id=$1)::text units,
        (SELECT count(*) FROM rockdev.geology_snapshots WHERE source_id=$2)::text snapshots,
        (SELECT count(*) FROM rockdev.discovery_context_epochs WHERE source_kind='GEOLOGY' AND source_id=$1)::text events`,
      [identity.snapshotId, identity.sourceId])).rows[0]!;
    assert.deepEqual(afterReplay, { units: "2208", snapshots: "1", events: "1" });
    Object.assign(details, { imported, replayed, packetSha256: snapshot.packetSha256, epochBefore, counts, noVeto,
      activationEvents: Number(events), importSeconds, replaySeconds });
  });
  // Independently verify the outer rollback after all service transactions ended.
  const url = new URL((await readFile(databaseFile, "utf8")).trim());
  assert(url.hostname === "127.0.0.1" && url.port === "55487" && url.pathname === "/rockdev");
  const pool = new pg.Pool({ connectionString: url.toString(), max: 1 });
  try {
    const remaining = (await pool.query<{ snapshots: string; units: string; events: string }>(`
      SELECT (SELECT count(*) FROM rockdev.geology_snapshots WHERE source_id=$1)::text snapshots,
        (SELECT count(*) FROM rockdev.geology_units WHERE snapshot_id=$2)::text units,
        (SELECT count(*) FROM rockdev.discovery_context_epochs WHERE source_kind='GEOLOGY' AND source_id=$2)::text events`,
      [identity.sourceId, identity.snapshotId])).rows[0]!;
    assert.deepEqual(remaining, { snapshots: "0", units: "0", events: "0" });
    details.rollbackVerified = true;
  } finally { await pool.end(); }
  const receipt = {
    contract: "topomare.rockdev.geology-import-proof.v1", startedAt, completedAt: new Date().toISOString(),
    nodeVersion: process.version, packetPath, packetFileSha256: loaded.sha256, packetByteSize: loaded.byteSize,
    snapshotId: identity.snapshotId, sourceSha256: identity.sourceSha256, packetReadParseSeconds,
    totalSeconds: (performance.now() - started) / 1000, ...details, resources: await resources(),
    limits: "Actual installer dependency graph and import service; local development PostGIS uses its own database budget; no production writes.",
  };
  await writeFile(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify(receipt));
}

void main().catch(async error => {
  const receipt = { contract: "topomare.rockdev.geology-import-proof-failure.v1", startedAt,
    failedAt: new Date().toISOString(), elapsedSeconds: (performance.now() - started) / 1000,
    error: installationFailure(error, "GEOLOGY"), resources: await resources() };
  await writeFile(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  console.error(JSON.stringify(receipt)); process.exitCode = 1;
});
