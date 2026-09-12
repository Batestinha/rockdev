// Bundle with esbuild (platform=node, format=esm, target=node22) and set
// ROCKDEV_TEST_TUNING_NATIVE_BRIDGE to that bundle when running the existing
// test_generate_cliff_toe_candidates.py fixture in the pinned native runtime.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { canonicalJson, RockdevCliffToeApronConfigurationSchema,
  RockdevTuningCoverageReceiptSchema, RockdevTuningSourceWorkSchema } from "@topomare/rockdev-contracts";
import { tuningDigest } from "@topomare/rockdev-detector-tuning";
import { DetectorTuningNative, TuningNativeFailure } from "../../services/detector-tuning-worker/src/native.js";
import { DetectorTuningWorker } from "../../services/detector-tuning-worker/src/worker.js";

let inputText = "";
for await (const chunk of process.stdin) inputText += chunk.toString("utf8");
const input = JSON.parse(inputText);
const root = await realpath(input.root), sourceRoot = join(root, "worker-source"), temporaryRoot = join(root, "worker-tmp");
await mkdir(join(sourceRoot, "inputs"), { recursive: true });
await mkdir(temporaryRoot, { mode: 0o700 });
await writeFile(join(root, "manifest.json"), canonicalJson({ fixture: "existing-cliff-toe-raster" }));
const artifacts = [];
for (const [kind, fileName] of [["SOURCE_MANIFEST", "manifest.json"], ["LIDAR_COG", "analysis.tif"],
  ["LAND_AOI", "aoi.geojson"], ["ACCESS_WAYS", "access.geojson"]]) {
  const objectKey = `inputs/${fileName}`;
  await copyFile(join(root, fileName), join(sourceRoot, objectKey));
  const bytes = await readFile(join(sourceRoot, objectKey));
  artifacts.push({ kind, fileName, objectKey, byteSize: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
}
const body = { sourceRegistrationId: randomUUID(), sourceReleaseId: randomUUID(), artifacts, imageDigest: input.imageDigest };
const work = RockdevTuningSourceWorkSchema.parse({ ...body, sourceWorkSha256: tuningDigest(body) });
const config = { enabled: true, imageDigest: input.imageDigest, sourceRoot, temporaryRoot,
  apiOrigin: "http://api:3300", token: "native-integration-fixture-token-0001", pollMilliseconds: 60_000,
  nativeTimeoutMilliseconds: 15_000, pythonExecutable: input.python, terrainScript: input.terrainScript };
const native = new DetectorTuningNative(config);
let published = false;
const transport = async (url, request) => {
  assert.equal(request.headers.authorization, `Bearer ${config.token}`);
  assert.equal(request.redirect, "error");
  if (url.endsWith("/claims")) return new Response(null, { status: 204 });
  if (url.endsWith("/source-work")) return Response.json(work);
  assert.equal(url, "http://api:3300/internal/v1/rockdev/detector-tuning/source-coverage");
  const { canonicalReceipt } = JSON.parse(request.body);
  const receipt = RockdevTuningCoverageReceiptSchema.parse(JSON.parse(canonicalReceipt));
  assert.equal(canonicalReceipt, canonicalJson(receipt));
  assert.deepEqual(receipt.coverage, input.coverage);
  assert.equal(receipt.sourceWorkSha256, work.sourceWorkSha256);
  assert.equal(receipt.readerImageDigest, input.imageDigest);
  published = true;
  return Response.json({ sourceRegistrationId: work.sourceRegistrationId, receiptSha256: tuningDigest(receipt), replayed: false });
};
assert.equal(await new DetectorTuningWorker(config, native, transport).runOnce(), true);
assert.equal(published, true);
const configuration = RockdevCliffToeApronConfigurationSchema.parse(input.configuration);
await native.workspace(async directory => {
  const result = await native.evaluate(work, configuration, input.windows, directory, 0);
  assert.deepEqual(result, input.expected);
  assert.ok(result.predictions.length > 0);
});
await native.workspace(async directory => {
  const invalid = structuredClone(input.windows);
  invalid[0].coordinates[0][1][0] += 1_000;
  await assert.rejects(native.evaluate(work, configuration, invalid, directory, 0), error => {
    assert.ok(error instanceof TuningNativeFailure);
    assert.equal(error.evidence.code, "tuning_native_failed");
    assert.equal(error.evidence.exitCode, 1);
    assert.match(error.evidence.stderrExcerpt, /600 metre/u);
    return true;
  });
});
assert.deepEqual(await readdir(temporaryRoot), []);
process.stdout.write("TUNING_NATIVE_BRIDGE_OK\n");
