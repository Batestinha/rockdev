import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ROCKDEV_ARRABIDA_DETECTOR_SOURCE,
  RockdevDetectorRolloutEvidenceSchema,
  TerrainDetectorBootstrapJobV3Schema,
  type RockdevDetectorRolloutEvidence,
} from "@topomare/rockdev-contracts";
import { z } from "zod";

const COPY_BUFFER_BYTES = 8 * 1024 * 1024;
const MAXIMUM_JSON_BYTES = 2 * 1024 * 1024;
const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
const SeedReceiptSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal("topomare.rockdev.detector-artifact-seed-receipt.v1"),
  kind: z.enum(["SOURCE", "MODEL"]),
  manifestSha256: Sha256Schema,
  artifacts: z.array(z.object({
    targetFile: z.string().regex(/^(?:inputs|jobs)\/[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/u),
    sha256: Sha256Schema,
    byteSize: z.number().int().positive().max(64 * 1_073_741_824),
  }).strict()).min(1).max(16),
}).strict();
const WorkerReceiptSchema = z.object({
  schemaVersion: z.literal(2),
  contract: z.literal("topomare.rockdev.terrain-detector-receipt.v2"),
  jobSha256: Sha256Schema,
  runId: z.string().uuid(),
  manifestSha256: Sha256Schema,
  candidateSetSha256: Sha256Schema,
  submittedAt: z.string().datetime({ offset: true }),
}).strict();

export type DetectorRolloutStage = "SEEDED" | "FIELD_REVIEW" | "ACTIVE";

interface LocalRolloutEvidence {
  exactSourceArtifacts: boolean;
  sourceSeedReceipt: boolean;
  bootstrapReceipt: boolean;
  modelSeedReceipt: boolean;
  shadowReceipt: boolean;
  automaticReceipt: boolean;
}

function invariant(condition: boolean, code: string): asserts condition {
  if (!condition) throw new Error(code);
}

export function validateDetectorRolloutStage(
  stage: DetectorRolloutStage,
  database: RockdevDetectorRolloutEvidence | undefined,
  local: LocalRolloutEvidence,
): string[] {
  invariant(local.exactSourceArtifacts, "detector_source_artifacts_not_exact");
  invariant(local.sourceSeedReceipt, "detector_source_seed_receipt_missing");
  const checks = ["exact_source_artifacts", "source_seed_receipt"];
  if (stage === "SEEDED") return checks;
  invariant(database !== undefined, "detector_rollout_api_evidence_missing");
  invariant(
    database.sourceRegistered && database.sourceArtifactsExact && database.sourceApproved,
    "detector_source_not_registered_and_approved",
  );
  invariant(
    database.bootstrap?.succeeded === true &&
      database.bootstrap.boulderCandidateCount > 0 &&
      database.bootstrap.featureComplete &&
      local.bootstrapReceipt,
    "detector_field_review_gate_not_met",
  );
  checks.push(
    "approved_source",
    "successful_bootstrap_receipt",
    "boulder_candidates",
    "complete_features",
  );
  if (stage === "FIELD_REVIEW") return checks;
  invariant(local.modelSeedReceipt, "detector_model_seed_receipt_missing");
  invariant(
    database.active?.trainingReceiptPresent === true &&
      database.active.shadowEligible &&
      database.active.shadow.succeeded &&
      database.active.automatic.succeeded &&
      local.shadowReceipt && local.automaticReceipt,
    "detector_active_gate_not_met",
  );
  checks.push(
    "model_seed_receipt",
    "eligible_training_receipt",
    "active_model",
    "successful_shadow_receipt",
    "successful_automatic_receipt",
  );
  return checks;
}

function absoluteScopedPath(value: string, label: string): string {
  invariant(isAbsolute(value) && resolve(value) === value && value !== "/", `${label}_invalid`);
  return value;
}

async function readBounded(path: string, maximumBytes = MAXIMUM_JSON_BYTES): Promise<Buffer> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    invariant(metadata.isFile() && metadata.size > 0 && metadata.size <= maximumBytes,
      "detector_rollout_file_invalid");
    return await handle.readFile();
  } finally { await handle.close(); }
}

async function digestFile(
  path: string,
  expectedBytes?: number,
  maximumBytes = 64 * 1_073_741_824,
): Promise<{
  sha256: string;
  byteSize: number;
}> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    invariant(metadata.isFile() && metadata.size > 0 && metadata.size <= maximumBytes &&
      (expectedBytes === undefined || metadata.size === expectedBytes),
    "detector_rollout_artifact_size_mismatch");
    const digest = createHash("sha256");
    const buffer = Buffer.allocUnsafe(COPY_BUFFER_BYTES);
    let position = 0;
    while (position < metadata.size) {
      const length = Math.min(buffer.byteLength, metadata.size - position);
      const read = await handle.read(buffer, 0, length, position);
      invariant(read.bytesRead === length, "detector_rollout_artifact_ended_early");
      digest.update(buffer.subarray(0, length));
      position += length;
    }
    return { sha256: digest.digest("hex"), byteSize: metadata.size };
  } finally { await handle.close(); }
}

export function requiredDetectorSourceTargetFiles(
  detectorGenerationEnabled: boolean,
): string[] {
  const reviewed = ROCKDEV_ARRABIDA_DETECTOR_SOURCE;
  return [
    `inputs/${reviewed.sourceManifest.fileName}`,
    `inputs/${reviewed.lidarCog.fileName}`,
    `inputs/${reviewed.landAoi.fileName}`,
    ...(detectorGenerationEnabled ? [`inputs/${reviewed.accessWays.fileName}`] : []),
    `jobs/${reviewed.bootstrapJob.fileName}`,
  ];
}

async function exactSourceEvidence(
  dataRoot: string,
  detectorGenerationEnabled: boolean,
): Promise<{
  exact: boolean;
  bootstrapJobSha256: string;
  bindings: Array<{ targetFile: string; sha256: string; byteSize: number }>;
}> {
  const reviewed = ROCKDEV_ARRABIDA_DETECTOR_SOURCE;
  // Intentionally sequential: the 4.6 GB COG never competes with another bulk read.
  const manifest = await digestFile(
    join(dataRoot, "inputs", reviewed.sourceManifest.fileName),
    undefined,
    16 * 1024 * 1024,
  );
  const cog = await digestFile(
    join(dataRoot, "inputs", reviewed.lidarCog.fileName),
    reviewed.lidarCog.byteSize,
  );
  const aoi = await digestFile(
    join(dataRoot, "inputs", reviewed.landAoi.fileName),
    reviewed.landAoi.byteSize,
  );
  const accessWays = detectorGenerationEnabled
    ? await digestFile(
      join(dataRoot, "inputs", reviewed.accessWays.fileName),
      reviewed.accessWays.byteSize,
      512 * 1_048_576,
    )
    : undefined;
  const jobPath = join(dataRoot, "jobs", reviewed.bootstrapJob.fileName);
  const jobBytes = await readBounded(jobPath, 64 * 1024);
  const job = TerrainDetectorBootstrapJobV3Schema.parse(JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(jobBytes),
  ));
  invariant(
    job.sourceReleaseId === reviewed.sourceReleaseId &&
      job.sourceFile === reviewed.sourceManifest.fileName &&
      job.analysisCogFile === reviewed.lidarCog.fileName &&
      job.aoiFile === reviewed.landAoi.fileName &&
      job.scan.analysisResolutionMetres === 2 &&
      job.scan.heuristicThreshold === 0.35 &&
      job.scan.minimumSeparationMetres === 12 &&
      job.scan.maximumCandidates === 5_000,
    "detector_bootstrap_job_not_reviewed",
  );
  const jobSha256 = createHash("sha256").update(jobBytes).digest("hex");
  return {
    exact: manifest.sha256 === reviewed.sourceManifest.sha256 &&
      cog.sha256 === reviewed.lidarCog.sha256 && aoi.sha256 === reviewed.landAoi.sha256 &&
      (accessWays === undefined || accessWays.sha256 === reviewed.accessWays.sha256),
    bootstrapJobSha256: jobSha256,
    bindings: [
      { targetFile: `inputs/${reviewed.sourceManifest.fileName}`, ...manifest },
      { targetFile: `inputs/${reviewed.lidarCog.fileName}`, ...cog },
      { targetFile: `inputs/${reviewed.landAoi.fileName}`, ...aoi },
      ...(accessWays === undefined
        ? []
        : [{ targetFile: `inputs/${reviewed.accessWays.fileName}`, ...accessWays }]),
      { targetFile: `jobs/${reviewed.bootstrapJob.fileName}`, sha256: jobSha256,
        byteSize: jobBytes.byteLength },
    ],
  };
}

async function seedReceiptExists(
  dataRoot: string,
  kind: "SOURCE" | "MODEL",
  requiredBindings: Array<{ targetFile: string; sha256: string; byteSize: number }> = [],
): Promise<boolean> {
  const names = (await readdir(join(dataRoot, "receipts")))
    .filter((name) => name.startsWith(`${kind.toLowerCase()}-seed-`) && name.endsWith(".json"))
    .sort();
  invariant(names.length <= 100, "detector_seed_receipt_count_exceeded");
  for (const name of names) {
    const receipt = SeedReceiptSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true })
      .decode(await readBounded(join(dataRoot, "receipts", name), 64 * 1024))));
    if (receipt.kind !== kind) continue;
    if (kind === "SOURCE" && (
      requiredBindings.length < 4 || requiredBindings.length > 5 ||
      receipt.artifacts.length !== requiredBindings.length
    )) continue;
    if (kind === "MODEL" && (
      receipt.artifacts.length !== 3 ||
      !receipt.artifacts.some((artifact) => /^inputs\/model-[a-f0-9]{64}\.json$/u
        .test(artifact.targetFile)) ||
      !receipt.artifacts.some((artifact) => /^inputs\/training-[a-f0-9]{64}\.json$/u
        .test(artifact.targetFile)) ||
      !receipt.artifacts.some((artifact) => /^jobs\/cnn-shadow-[a-f0-9]{64}\.job\.json$/u
        .test(artifact.targetFile))
    )) continue;
    if (requiredBindings.every((binding) => receipt.artifacts.some((artifact) =>
      artifact.targetFile === binding.targetFile && artifact.sha256 === binding.sha256 &&
      artifact.byteSize === binding.byteSize))) return true;
  }
  return false;
}

async function workerReceiptExists(
  dataRoot: string,
  jobSha256: string | undefined,
  runId?: string,
): Promise<boolean> {
  if (!jobSha256 || !runId) return false;
  try {
    const receipt = WorkerReceiptSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true })
      .decode(await readBounded(join(dataRoot, "receipts", `${jobSha256}.json`), 64 * 1024))));
    return receipt.jobSha256 === jobSha256 && receipt.runId === runId;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function readToken(path: string): Promise<string> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    invariant(metadata.isFile() && metadata.size >= 32 && metadata.size <= 4_096 &&
      (metadata.mode & 0o077) === 0, "detector_rollout_token_invalid");
    const token = (await handle.readFile("utf8")).trim();
    invariant(token.length >= 32 && !/[\0\r\n]/u.test(token), "detector_rollout_token_invalid");
    return token;
  } finally { await handle.close(); }
}

function exactApiOrigin(value: string): string {
  const url = new URL(value);
  const privateHttp = url.protocol === "http:" &&
    (url.hostname === "api" || url.hostname === "localhost" || url.hostname === "127.0.0.1");
  invariant(
    (url.protocol === "https:" || privateHttp) && url.origin === value &&
      !url.username && !url.password && !url.search && !url.hash,
    "detector_rollout_api_origin_invalid",
  );
  return value;
}

async function boundedJsonResponse(response: Response): Promise<unknown> {
  invariant(response.ok, `detector_rollout_api_rejected:${response.status}`);
  const declared = Number(response.headers.get("content-length") ?? "0");
  invariant(declared <= 64 * 1024, "detector_rollout_api_response_too_large");
  invariant(response.body !== null, "detector_rollout_api_response_missing");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      byteLength += next.value.byteLength;
      if (byteLength > 64 * 1024) {
        await reader.cancel().catch(() => undefined);
        throw new Error("detector_rollout_api_response_too_large");
      }
      chunks.push(next.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

async function main(): Promise<void> {
  const values = process.argv.slice(2);
  invariant(
    values.length === 10 && values[0] === "--stage" && values[2] === "--data-root" &&
      values[4] === "--api-origin" && values[6] === "--token-file" &&
      values[8] === "--detector-generation-enabled",
    "usage",
  );
  const stage = z.enum(["SEEDED", "FIELD_REVIEW", "ACTIVE"]).parse(values[1]);
  const dataRoot = absoluteScopedPath(values[3]!, "detector_data_root");
  const apiOrigin = exactApiOrigin(values[5]!);
  const tokenPath = absoluteScopedPath(values[7]!, "detector_token_file");
  const detectorGenerationEnabled = z.enum(["true", "false"]).parse(values[9]) === "true";
  const source = await exactSourceEvidence(dataRoot, detectorGenerationEnabled);
  invariant(
    JSON.stringify(source.bindings.map((binding) => binding.targetFile)) ===
      JSON.stringify(requiredDetectorSourceTargetFiles(detectorGenerationEnabled)),
    "detector_source_binding_set_invalid",
  );
  const local: LocalRolloutEvidence = {
    exactSourceArtifacts: source.exact,
    sourceSeedReceipt: await seedReceiptExists(dataRoot, "SOURCE", source.bindings),
    bootstrapReceipt: false,
    modelSeedReceipt: false,
    shadowReceipt: false,
    automaticReceipt: false,
  };
  let database: RockdevDetectorRolloutEvidence | undefined;
  if (stage !== "SEEDED") {
    const token = await readToken(tokenPath);
    database = RockdevDetectorRolloutEvidenceSchema.parse(await boundedJsonResponse(await fetch(
      `${apiOrigin}/internal/v1/rockdev/detector-rollout-evidence`,
      {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(60_000),
      },
    )));
    invariant(database.sourceReleaseId === ROCKDEV_ARRABIDA_DETECTOR_SOURCE.sourceReleaseId,
      "detector_rollout_source_release_mismatch");
    local.bootstrapReceipt = await workerReceiptExists(
      dataRoot,
      database.bootstrap?.jobSha256 ?? source.bootstrapJobSha256,
      database.bootstrap?.runId,
    );
    if (stage === "ACTIVE") {
      local.modelSeedReceipt = await seedReceiptExists(dataRoot, "MODEL");
      local.shadowReceipt = await workerReceiptExists(
        dataRoot,
        database.active?.shadow.jobSha256,
        database.active?.shadow.runId,
      );
      local.automaticReceipt = await workerReceiptExists(
        dataRoot,
        database.active?.automatic.jobSha256,
        database.active?.automatic.runId,
      );
    }
  }
  const checks = validateDetectorRolloutStage(stage, database, local);
  process.stdout.write(`${JSON.stringify({
    schemaVersion: 1,
    contract: "topomare.rockdev.detector-rollout-validation.v1",
    stage,
    status: "passed",
    checks,
    checkedAt: new Date().toISOString(),
  })}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await main();
}
