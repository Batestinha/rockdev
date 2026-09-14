/** Explicit development acceptance using retained public LiDAR files and an
 * owned loopback PostgreSQL fixture. No production credentials or services. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { readFile, writeFile, mkdir, link } from "node:fs/promises";
import { join, resolve } from "node:path";
import pg from "pg";
import { NationalDetectorWorkSchema, NationalDetectorProfileSchema } from "@topomare/rockdev-contracts";
import { NationalDetectorService, nationalDigest } from "../../services/api/src/rockdev/national-detector-service.js";
import { NationalDetectorWorker } from "../../services/terrain-detector-worker/src/national-worker.js";

const root = resolve(process.env.ROCKDEV_NATIONAL_SMOKE_ROOT ?? "../rockdev-national-artifacts");
const output = join(root, `detector-final-${Date.now().toString(36)}`);
await mkdir(output, { mode: 0o700 });
const url = new URL((await readFile(join(root, "test-database-url"), "utf8")).trim());
if (url.hostname !== "127.0.0.1" || url.port !== "55437" || url.pathname !== "/rockdev") throw new Error("owned isolated database required");
const migration = JSON.parse(await readFile(process.env.ROCKDEV_NATIONAL_SMOKE_MIGRATION_REPORT ?? join(root, "national-migration-acceptance-final.json"), "utf8"));
const template = migration.databases[0];
if (migration.passed !== true || !/^national_fresh_[a-z0-9]+$/.test(template)) throw new Error("verified fresh template required");
const admin = new pg.Client({ connectionString: new URL("/postgres", url).toString() });
await admin.connect();
try {
  assert.equal((await admin.query("SELECT pid FROM pg_stat_activity WHERE datname='rockdev'")).rowCount, 0);
  await admin.query(`ALTER DATABASE rockdev RENAME TO national_before_native_${Date.now().toString(36)}`);
  await admin.query(`CREATE DATABASE rockdev OWNER rockdev_owner TEMPLATE ${template}`);
} finally { await admin.end(); }
const owner = new pg.Pool({ connectionString: url.toString(), max: 1 });
const pool = new pg.Pool({ connectionString: url.toString(), options: "-c role=rockdev_api", max: 2 });
const service = new NationalDetectorService(pool);
const old = NationalDetectorWorkSchema.parse(JSON.parse(await readFile(join(root, "detector-smoke/work.json"), "utf8")));
const bootstrap = JSON.parse(await readFile(join(root, "national-bootstrap.json"), "utf8"));
const profile = NationalDetectorProfileSchema.parse({ ...old.profile, profileId: randomUUID(), algorithmSha256: bootstrap.profile.algorithmSha256 });
const sourceRoot = join(output, "national", "sources", nationalDigest(old.source));
await mkdir(sourceRoot, { recursive: true, mode: 0o700 });
for (const asset of [...old.source.assets, old.source.access]) await link(join(root, "detector-smoke/inputs", asset.fileName), join(sourceRoot, asset.fileName));
const calls: string[] = [];
const server = createServer((req, res) => { void (async () => {
  if (req.headers.authorization !== "Bearer isolated-national-worker-fixture") throw new Error("fixture authentication failed");
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > 16 * 1024 ** 2) throw new Error("fixture body bound exceeded"); chunks.push(chunk); }
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8")), action = req.url?.split("/").at(-1);
  calls.push(action!); let value: unknown;
  switch (action) {
    case "claim": value = await service.claim(); break;
    case "heartbeat": value = { active: await service.heartbeat(body.jobId, body.leaseId) }; break;
    case "advance": value = await service.advance(body); break;
    case "publish": value = await service.publish(body.run, body.leaseId); break;
    case "failed": await service.failed(body.jobId, body.leaseId, body.code); value = {}; break;
    default: throw new Error("unexpected fixture route");
  }
  res.writeHead(value === undefined ? 204 : 200, { "content-type": "application/json" }); res.end(value === undefined ? undefined : JSON.stringify(value));
})().catch(error => { console.error(error instanceof Error ? error.message : "fixture request failed"); res.writeHead(500); res.end(); }); });
try {
  await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-native-national',$2)", ["a".repeat(64), randomUUID()]);
  await service.register(old.source, profile, randomUUID());
  await pool.query("UPDATE rockdev.national_detector_jobs SET retry_after=clock_timestamp()+interval '1 day' WHERE cell_x<>$1 OR cell_y<>$2", [old.cell.x, old.cell.y]);
  await pool.query("UPDATE rockdev.national_processing_control SET paused=(territory<>'MAINLAND')");
  await new Promise<void>(resolveListen => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address(); assert(address && typeof address === "object");
  const worker = new NationalDetectorWorker({ dataRoot: output, pythonExecutable: resolve("../rockdev-national-python/bin/python"),
    cliffGeneratorScript: resolve("scripts/generate-cliff-toe-candidates.py"), manualExtractorScript: resolve("scripts/extract-manual-boulder-features.py"),
    extractorImageDigest: "sha256:" + "a".repeat(64), apiOrigin: `http://127.0.0.1:${address.port}`, importToken: "isolated-national-worker-fixture",
    pollMilliseconds: 1000, detectorGenerationEnabled: true });
  assert.equal(await worker.runOnce(), true);
  const run = (await pool.query("SELECT j.id,j.stage,r.run_sha256,r.candidate_count FROM rockdev.national_detector_jobs j JOIN rockdev.national_detector_runs r ON r.job_id=j.id")).rows;
  assert.equal(run.length, 1); assert.equal(run[0].stage, "COMPLETED"); assert(run[0].candidate_count > 0);
  const feed = await service.candidates({ west: -10, south: 37, east: -7, north: 40, limit: 500, offset: 0 });
  assert.equal(feed.candidates.length, run[0].candidate_count);
  const stages = (await pool.query("SELECT stage FROM rockdev.national_detector_receipts WHERE job_id=$1 ORDER BY recorded_at", [run[0].id])).rows.map(r => r.stage);
  assert.deepEqual(stages, ["ACQUIRE", "PREPARE", "SCAN", "PUBLISH"]);
  assert.equal(calls.includes("failed"), false);
  const receipt = { passed: true, algorithmSha256: profile.algorithmSha256, sourceManifestSha256: profile.sourceManifestSha256, run: run[0], stages, httpCalls: calls, feedCount: feed.candidates.length };
  await writeFile(join(output, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify({ ...receipt, output }));
} finally { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); await pool.query("UPDATE rockdev.national_processing_control SET paused=true"); await pool.end(); await owner.end(); }
