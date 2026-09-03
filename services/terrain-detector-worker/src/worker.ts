import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  canonicalJson,
  ROCKDEV_DETECTOR_RUN_V4_CONTRACT,
  ROCKDEV_DETECTOR_FEATURE_BATCH_CONTRACT,
  ROCKDEV_DETECTOR_JOB_EVENT_CONTRACT,
  ROCKDEV_DETECTOR_RUN_V2_CONTRACT,
  RockdevCompactCnnModelSchema,
  RockdevDetectorFeatureBatchSchema,
  RockdevDetectorGenerationWorkSchema,
  RockdevManualBoulderExtractionWorkSchema,
  RockdevManualBoulderFeatureEvidenceSchema,
  RockdevDetectorRunV4Schema,
  RockdevNearestWayEvidenceSchema,
  RockdevDetectorPublishedJobSchema,
  RockdevDetectorRunImportV1Schema,
  RockdevDetectorRunImportV2Schema,
  RockdevDetectorTrainingReceiptSchema,
  RockdevTerrainPatchSchema,
  RockdevTerrainChannelsSchema,
  TerrainDetectorJobSchema,
  rockdevDetectorScores,
  rockdevTerrainHeuristic,
  type RockdevCompactCnnModel,
  type RockdevDetectorFeatureBatch,
  type RockdevDetectorGenerationWork,
  type RockdevManualBoulderExtractionWork,
  type RockdevManualBoulderFeatureEvidence,
  type RockdevDetectorRunV4,
  type RockdevDetectorRunImportV2,
  type RockdevDetectorTrainingReceipt,
  type RockdevTerrainPatch,
  type TerrainDetectorJob,
  type TerrainDetectorJobV3,
} from "@topomare/rockdev-contracts";
import { z } from "zod";
import type { TerrainDetectorWorkerConfig } from "./config.js";

const MAXIMUM_JOB_BYTES = 64 * 1024;
const MAXIMUM_RUN_BYTES = 16 * 1024 * 1024;
const MAXIMUM_CANDIDATE_BYTES = 256 * 1024 * 1024;
const MAXIMUM_MODEL_BYTES = 2 * 1024 * 1024;
const MAXIMUM_RECEIPT_BYTES = 2 * 1024 * 1024;
const MAXIMUM_SOURCE_BYTES = 16 * 1024 * 1024;
const FEATURE_BATCH_SIZE = 250;
const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);

const SourceManifestBindingsSchema = z.object({
  sourceReleaseId: z.string().uuid(),
  regionId: z.string().trim().min(1).max(255),
  provider: z.string().trim().min(1).max(120),
  dataset: z.string().trim().min(1).max(240),
  mapCatalogVersion: z.string().trim().min(1).max(255),
  observedAt: z.string().datetime({ offset: true }),
  inputs: z.array(z.object({
    kind: z.string(),
    fileName: z.string(),
    sha256: Sha256Schema,
    byteSize: z.number().int().positive(),
  }).passthrough()).max(10_000),
  privateArtifacts: z.array(z.object({
    fileName: z.string(),
    sha256: Sha256Schema,
    byteSize: z.number().int().positive(),
  }).passthrough()).max(32).default([]),
}).passthrough();
type SourceManifest = z.output<typeof SourceManifestBindingsSchema>;

const CandidateSetSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal("topomare.rockdev.terrain-candidates.v1"),
  mode: z.enum(["SHADOW", "AUTO_CREATE"]),
  generatedAt: z.string().datetime({ offset: true }),
  thresholds: z.object({
    heuristic: z.number().min(0).max(1),
    model: z.number().min(0).max(1),
    ensemble: z.number().min(0).max(1),
  }).strict(),
  candidates: z.array(RockdevTerrainPatchSchema).max(10_000),
}).strict();
type CandidateSet = z.output<typeof CandidateSetSchema>;

const CliffToeGeneratorOutputSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal("topomare.rockdev.cliff-toe-candidates.v1"),
  algorithm: z.literal("CLIFF_TOE_APRON_V1"),
  resolutionMetres: z.number().min(0.1).max(8),
  proposals: z.array(z.object({
    stableGridKey: z.string().regex(/^[0-9]+:[0-9]+:component-[0-9]{8}:[0-9]+:[0-9]+$/u),
    location: z.object({ type: z.literal("Point"), coordinates: z.tuple([
      z.number().min(-180).max(180), z.number().min(-90).max(90),
    ]) }).strict(),
    footprint: z.object({ type: z.literal("Polygon"), coordinates: z.array(
      z.array(z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)])).min(4).max(100),
    ).length(1) }).strict(),
    componentScores: z.object({
      sourceSlope: z.number().min(0).max(1),
      sourceCurvature: z.number().min(0).max(1),
      verticalDrop: z.number().min(0).max(1),
      landingGentleness: z.number().min(0).max(1),
      landingRoughness: z.number().min(0).max(1),
      landingRelief: z.number().min(0).max(1),
      access: z.number().min(0).max(1),
    }).strict(),
    weightedScore: z.number().min(0).max(1),
    sourceCliff: z.object({
      componentId: z.string().regex(/^component-[0-9]{8}$/u),
      areaSquareMetres: z.number().positive(),
      maximumSlopeDegrees: z.number().min(0).max(90),
      maximumAbsoluteCurvaturePerMetre: z.number().nonnegative(),
      seedLocation: z.object({ type: z.literal("Point"), coordinates: z.tuple([
        z.number().min(-180).max(180), z.number().min(-90).max(90),
      ]) }).strict(),
      cellsSha256: Sha256Schema,
    }).strict(),
    descent: z.object({
      lengthMetres: z.number().nonnegative().max(500),
      verticalDropMetres: z.number().nonnegative().max(10_000),
      stepCount: z.number().int().positive().max(10_000),
    }).strict(),
    traceSha256: Sha256Schema,
    landing: z.object({
      firstQualifyingStep: z.number().int().positive().max(10_000),
      meanSlopeDegrees: z.number().min(0).max(90),
      roughnessMetres: z.number().nonnegative(),
      localReliefMetres: z.number().nonnegative(),
      qualifyingFraction: z.number().min(0).max(1),
      patchCellsSha256: Sha256Schema,
    }).strict(),
    terrainChannels: RockdevTerrainChannelsSchema,
    nearestWay: RockdevNearestWayEvidenceSchema.nullable(),
    reasonCodes: z.array(z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u)).max(32),
  }).strict()).max(10_000),
}).strict();

const ManualExtractorOutputSchema = z.discriminatedUnion("eligibility", [
  z.object({
    schemaVersion: z.literal(1),
    contract: z.literal("topomare.rockdev.manual-boulder-extractor-output.v1"),
    eligibility: z.literal("INCLUDED"),
    channels: RockdevTerrainChannelsSchema,
    featureSha256: Sha256Schema,
    spatialBlock: z.string().regex(/^-?[0-9]+:-?[0-9]+$/u),
  }).strict(),
  z.object({
    schemaVersion: z.literal(1),
    contract: z.literal("topomare.rockdev.manual-boulder-extractor-output.v1"),
    eligibility: z.literal("OUTSIDE_COVERAGE"),
    exclusionEvidence: z.record(
      z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,127}$/u),
      z.union([z.string().max(2_000), z.number(), z.boolean(), z.null()]),
    ),
  }).strict(),
]);

interface InputDocument<T> {
  bytes: Buffer;
  sha256: string;
  value: T;
}

async function readBounded(path: string, maximumBytes: number): Promise<Buffer> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size < 2 || metadata.size > maximumBytes) {
      throw new Error(`${path} is not one bounded regular file`);
    }
    return await handle.readFile();
  } finally { await handle.close(); }
}

async function readJson<Schema extends z.ZodTypeAny>(
  path: string,
  maximumBytes: number,
  schema: Schema,
): Promise<InputDocument<z.output<Schema>>> {
  const bytes = await readBounded(path, maximumBytes);
  return {
    bytes,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    value: schema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))),
  };
}

async function exists(path: string): Promise<boolean> {
  try {
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    await handle.close();
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function digestFile(path: string, maximumBytes: number): Promise<{
  sha256: string;
  byteSize: number;
}> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size < 1 || metadata.size > maximumBytes) {
      throw new Error(`${path} is not one bounded regular file`);
    }
    const digest = createHash("sha256");
    for await (const chunk of handle.createReadStream({ autoClose: false })) digest.update(chunk);
    return { sha256: digest.digest("hex"), byteSize: metadata.size };
  } finally { await handle.close(); }
}

async function requireSourceBinding(input: {
  path: string;
  binding: { sha256: string; byteSize: number } | undefined;
  maximumBytes: number;
  label: string;
}): Promise<{ sha256: string; byteSize: number }> {
  if (!input.binding) throw new Error(`${input.label} is absent from the immutable source manifest`);
  const actual = await digestFile(input.path, input.maximumBytes);
  if (actual.sha256 !== input.binding.sha256 || actual.byteSize !== input.binding.byteSize) {
    throw new Error(`${input.label} differs from the immutable source manifest`);
  }
  return actual;
}

async function execute(command: string, arguments_: string[]): Promise<void> {
  const childEnvironment = Object.fromEntries([
    "PATH", "LANG", "LC_ALL", "PROJ_DATA", "GDAL_DATA", "GDAL_DRIVER_PATH",
    "GEOTIFF_CSV", "GTIFF_REPORT_COMPD_CS", "REPORT_COMPD_CS",
  ].flatMap((name) => process.env[name] === undefined ? [] : [[name, process.env[name]!]]));
  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn(command, arguments_, {
      shell: false,
      stdio: ["ignore", "ignore", "inherit"],
      env: childEnvironment,
    });
    child.once("error", reject);
    child.once("exit", (status, signal) => status === 0
      ? resolvePromise()
      : reject(new Error(`terrain detector build failed (${status ?? signal ?? "unknown"})`)));
  });
}

async function boundedResponseText(response: Response, maximumBytes: number): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > maximumBytes) return "response exceeded its diagnostic byte bound";
  if (!response.body) return "response had no diagnostic body";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > maximumBytes) {
        await reader.cancel().catch(() => undefined);
        return "response exceeded its diagnostic byte bound";
      }
      chunks.push(next.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes).slice(0, 1_000);
}

async function boundedResponseJson(response: Response, maximumBytes: number): Promise<unknown> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > maximumBytes) throw new Error("detector API response exceeded its byte bound");
  if (!response.body) throw new Error("detector API returned no JSON body");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > maximumBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error("detector API response exceeded its byte bound");
      }
      chunks.push(next.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

async function writeBytesExclusive(path: string, bytes: Uint8Array): Promise<void> {
  const output = await open(
    path,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    await output.writeFile(bytes);
    await output.sync();
  } finally { await output.close(); }
}

async function writeExclusive(path: string, value: unknown): Promise<void> {
  await writeBytesExclusive(path, Buffer.from(`${JSON.stringify(value)}\n`));
}

function sha256Canonical(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function deterministicUuid(seed: string, purpose: string): string {
  const bytes = createHash("sha256").update(`${purpose}\0${seed}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function stableCandidateKey(sourceReleaseId: string, patch: RockdevTerrainPatch): string {
  return sha256Canonical({
    sourceReleaseId,
    location: patch.location,
    candidateKind: patch.candidateKind,
  });
}

export function buildDetectorRunV3(input: {
  job: TerrainDetectorJobV3;
  jobSha256: string;
  source: SourceManifest;
  sourceManifestSha256: string;
  candidateSet: CandidateSet;
  model?: RockdevCompactCnnModel;
  modelSha256?: string;
  trainingReceipt?: RockdevDetectorTrainingReceipt;
  trainingReceiptSha256?: string;
}): { run: RockdevDetectorRunImportV2; features: Map<string, RockdevTerrainPatch["channels"]> } {
  if (
    input.source.sourceReleaseId !== input.job.sourceReleaseId ||
    input.candidateSet.generatedAt !== input.job.generatedAt ||
    input.candidateSet.mode !== input.job.mode ||
    canonicalJson(input.candidateSet.thresholds) !== canonicalJson(input.job.thresholds)
  ) {
    throw new Error("generated candidates differ from the v3 job identity");
  }
  if (input.job.detectorKind === "COMPACT_CNN") {
    if (!input.model || !input.modelSha256 || !input.trainingReceipt ||
        !input.trainingReceiptSha256) {
      throw new Error("compact CNN job is missing its model or training receipt");
    }
    if (
      input.model.modelVersion !== input.trainingReceipt.modelVersion ||
      input.modelSha256 !== input.trainingReceipt.modelSha256 ||
      input.job.snapshotSha256 !== input.trainingReceipt.snapshotSha256 ||
      !input.trainingReceipt.sourceReleaseIds.includes(input.job.sourceReleaseId)
    ) {
      throw new Error("compact CNN job differs from its immutable training receipt");
    }
  }
  const features = new Map<string, RockdevTerrainPatch["channels"]>();
  const candidates = input.candidateSet.candidates.flatMap((patch) => {
    const heuristic = rockdevTerrainHeuristic(patch.channels);
    const score = input.job.detectorKind === "COMPACT_CNN"
      ? rockdevDetectorScores(input.model!, patch.channels)
      : {
          heuristicScore: heuristic.score,
          ensembleScore: heuristic.score,
          reasonCodes: heuristic.reasonCodes,
        };
    const passes = input.job.detectorKind === "COMPACT_CNN"
      ? score.heuristicScore >= input.job.thresholds.heuristic &&
        "modelScore" in score && score.modelScore >= input.job.thresholds.model &&
        score.ensembleScore >= input.job.thresholds.ensemble
      : score.heuristicScore >= input.job.thresholds.heuristic;
    if (!passes) return [];
    const stableKey = stableCandidateKey(input.job.sourceReleaseId, patch);
    const candidateId = deterministicUuid(`${input.job.jobId}:${stableKey}`, "terrain-candidate-v3");
    features.set(candidateId, patch.channels);
    return [{
      candidateId,
      stableKey,
      location: patch.location,
      footprint: patch.footprint,
      candidateKind: patch.candidateKind,
      ...score,
    }];
  });
  const runId = deterministicUuid(input.job.jobId, "terrain-run-v3");
  const validation = input.job.detectorKind === "COMPACT_CNN"
    ? {
        predictedPositives: input.trainingReceipt!.holdout.predictedPositives,
        truePositives: input.trainingReceipt!.holdout.truePositive,
        precision: input.trainingReceipt!.holdout.precision,
      }
    : { predictedPositives: 0, truePositives: 0, precision: 0 };
  const base = {
    schemaVersion: 2 as const,
    contract: ROCKDEV_DETECTOR_RUN_V2_CONTRACT,
    runId,
    jobId: input.job.jobId,
    detectorKind: input.job.detectorKind,
    mode: input.job.mode,
    regionId: input.source.regionId,
    sourceReleaseId: input.source.sourceReleaseId,
    sourceProvider: input.source.provider,
    sourceDataset: input.source.dataset,
    sourceManifestSha256: input.sourceManifestSha256,
    mapCatalogVersion: input.source.mapCatalogVersion,
    generatedAt: input.job.generatedAt,
    thresholds: input.job.thresholds,
    validation,
    candidates,
    ...(input.job.detectorKind === "COMPACT_CNN" ? {
      modelVersion: input.model!.modelVersion,
      modelSha256: input.modelSha256!,
      snapshotSha256: input.job.snapshotSha256,
      trainingReceiptSha256: input.trainingReceiptSha256!,
    } : {}),
  };
  return {
    run: RockdevDetectorRunImportV2Schema.parse({
      ...base,
      manifestSha256: sha256Canonical(base),
    }),
    features,
  };
}

export function detectorFeatureBatches(
  run: RockdevDetectorRunImportV2,
  features: ReadonlyMap<string, RockdevTerrainPatch["channels"]>,
): RockdevDetectorFeatureBatch[] {
  const result: RockdevDetectorFeatureBatch[] = [];
  for (let start = 0; start < run.candidates.length; start += FEATURE_BATCH_SIZE) {
    const batchIndex = start / FEATURE_BATCH_SIZE;
    const items = run.candidates.slice(start, start + FEATURE_BATCH_SIZE).map((candidate) => {
      const channels = features.get(candidate.candidateId);
      if (!channels) throw new Error(`candidate ${candidate.candidateId} has no retained features`);
      return { candidateId: candidate.candidateId, featureSha256: sha256Canonical(channels), channels };
    });
    const payload = {
      schemaVersion: 1 as const,
      contract: ROCKDEV_DETECTOR_FEATURE_BATCH_CONTRACT,
      batchId: deterministicUuid(`${run.runId}:${batchIndex}`, "terrain-feature-batch"),
      runId: run.runId,
      batchIndex,
      items,
    };
    result.push(RockdevDetectorFeatureBatchSchema.parse({
      ...payload,
      payloadSha256: sha256Canonical(payload),
    }));
  }
  return result;
}

export class TerrainDetectorWorker {
  constructor(private readonly config: TerrainDetectorWorkerConfig) {}

  private async postResponse(path: string, body: unknown, label: string): Promise<Response> {
    const response = await fetch(`${this.config.apiOrigin}${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.config.importToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) {
      const detail = await boundedResponseText(response, 16_384);
      throw new Error(`${label} (${response.status}): ${detail}`);
    }
    return response;
  }

  private async post(path: string, body: unknown, label: string): Promise<void> {
    const response = await this.postResponse(path, body, label);
    await response.body?.cancel().catch(() => undefined);
  }

  private async postJson<T>(
    path: string,
    body: unknown,
    label: string,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const response = await this.postResponse(path, body, label);
    return schema.parse(await boundedResponseJson(response, 64 * 1024));
  }

  private async nextV4Work(): Promise<RockdevDetectorGenerationWork | undefined> {
    const response = await fetch(
      `${this.config.apiOrigin}/internal/v1/rockdev/detector-generation-jobs/next`,
      {
        headers: { authorization: `Bearer ${this.config.importToken}` },
        signal: AbortSignal.timeout(60_000),
      },
    );
    if (response.status === 204) return undefined;
    if (!response.ok) {
      const detail = await boundedResponseText(response, 16_384);
      throw new Error(`detector API rejected v4-job retrieval (${response.status}): ${detail}`);
    }
    return RockdevDetectorGenerationWorkSchema.parse(
      await boundedResponseJson(response, 512 * 1024),
    );
  }

  private async nextManualBoulderWork(): Promise<RockdevManualBoulderExtractionWork | undefined> {
    const response = await fetch(
      `${this.config.apiOrigin}/internal/v1/rockdev/manual-boulder-feature-work/next`,
      {
        headers: { authorization: `Bearer ${this.config.importToken}` },
        signal: AbortSignal.timeout(60_000),
      },
    );
    if (response.status === 204) return undefined;
    if (!response.ok) {
      const detail = await boundedResponseText(response, 16_384);
      throw new Error(`detector API rejected manual-feature work (${response.status}): ${detail}`);
    }
    return RockdevManualBoulderExtractionWorkSchema.parse(
      await boundedResponseJson(response, 256 * 1024),
    );
  }

  private manualArtifactPath(work: RockdevManualBoulderExtractionWork,
    artifact: RockdevManualBoulderExtractionWork["analysisCog"] |
      RockdevManualBoulderExtractionWork["landAoi"]): string {
    const path = join(this.config.dataRoot, artifact.objectKey);
    if (!path.startsWith(`${this.config.dataRoot}/`)) {
      throw new Error("manual-feature artifact escaped the worker data root");
    }
    return path;
  }

  private async runManualBoulderWork(work: RockdevManualBoulderExtractionWork): Promise<boolean> {
    const { workSha256: _workSha256, ...workWithoutDigest } = work;
    if (sha256Canonical(workWithoutDigest) !== work.workSha256) {
      throw new Error("manual-feature work differs from its immutable digest");
    }
    const receiptPath = join(this.config.dataRoot, "receipts", `manual-${work.workSha256}.json`);
    let evidence: RockdevManualBoulderFeatureEvidence;
    if (await exists(receiptPath)) {
      evidence = RockdevManualBoulderFeatureEvidenceSchema.parse(JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          await readBounded(receiptPath, 1_048_576),
        ),
      ));
    } else {
      let result: z.output<typeof ManualExtractorOutputSchema> | {
        eligibility: "UNLOCATED" | "INVALID_ANCESTOR" | "DETECTOR_ORIGIN_DEDUPLICATED";
        exclusionEvidence: Record<string, string | number | boolean | null>;
      };
      if (work.creationOrigin === "DETECTOR") {
        result = {
          eligibility: "DETECTOR_ORIGIN_DEDUPLICATED",
          exclusionEvidence: { reason: "originating-candidate-already-supplies-label" },
        };
      } else if (work.location === null) {
        result = {
          eligibility: "UNLOCATED",
          exclusionEvidence: { reason: "boulder-has-no-position" },
        };
      } else if (!work.ancestorValid) {
        result = {
          eligibility: "INVALID_ANCESTOR",
          exclusionEvidence: { reason: "ancestor-is-busted-archived-or-deleted" },
        };
      } else {
        const analysisPath = this.manualArtifactPath(work, work.analysisCog);
        const aoiPath = this.manualArtifactPath(work, work.landAoi);
        const analysis = await digestFile(analysisPath, 64 * 1_073_741_824);
        if (analysis.sha256 !== work.analysisCog.sha256 ||
            analysis.byteSize !== work.analysisCog.byteSize) {
          throw new Error("manual-feature LiDAR differs from its source binding");
        }
        const aoi = await digestFile(aoiPath, 32 * 1_048_576);
        if (aoi.sha256 !== work.landAoi.sha256 || aoi.byteSize !== work.landAoi.byteSize) {
          throw new Error("manual-feature land AOI differs from its source binding");
        }
        const outputPath = join(this.config.dataRoot, "runs", `manual-${work.workSha256}.json`);
        if (!(await exists(outputPath))) {
          await execute(this.config.pythonExecutable, [
            this.config.manualExtractorScript,
            "--analysis", analysisPath,
            "--aoi", aoiPath,
            "--longitude", String(work.location.coordinates[0]),
            "--latitude", String(work.location.coordinates[1]),
            "--output", outputPath,
          ]);
        }
        result = (await readJson(outputPath, 1_048_576, ManualExtractorOutputSchema)).value;
        if (result.eligibility === "INCLUDED" &&
            sha256Canonical(result.channels) !== result.featureSha256) {
          throw new Error("manual-feature extractor channel digest is invalid");
        }
      }
      const evidenceBase = {
        schemaVersion: 1 as const,
        contract: "topomare.rockdev.manual-boulder-feature-evidence.v1" as const,
        evidenceId: deterministicUuid(work.workId, "manual-boulder-feature-evidence"),
        workId: work.workId,
        boulderId: work.boulderId,
        geometryRevision: work.geometryRevision,
        areaBindingId: work.areaBindingId,
        sourceReleaseId: work.sourceReleaseId,
        extractorImageDigest: this.config.extractorImageDigest,
        extractedAt: new Date().toISOString(),
        ...(result.eligibility === "INCLUDED" ? {
          eligibility: result.eligibility,
          channels: result.channels,
          featureSha256: result.featureSha256,
          spatialBlock: result.spatialBlock,
        } : {
          eligibility: result.eligibility,
          exclusionEvidence: result.exclusionEvidence,
        }),
      };
      evidence = RockdevManualBoulderFeatureEvidenceSchema.parse({
        ...evidenceBase,
        evidenceSha256: sha256Canonical(evidenceBase),
      });
      await writeBytesExclusive(receiptPath, Buffer.from(canonicalJson(evidence)));
    }
    if (evidence.workId !== work.workId || evidence.boulderId !== work.boulderId ||
        evidence.geometryRevision !== work.geometryRevision ||
        evidence.areaBindingId !== work.areaBindingId ||
        evidence.sourceReleaseId !== work.sourceReleaseId) {
      throw new Error("retained manual-feature receipt differs from current work");
    }
    await this.post(
      "/internal/v1/rockdev/manual-boulder-feature-evidence",
      evidence,
      "detector API rejected manual Boulder feature evidence",
    );
    return true;
  }

  private async v4JobEvent(
    work: RockdevDetectorGenerationWork,
    state: "RUNNING" | "FAILED" | "CANCELLED",
    detail: Record<string, string | number | boolean | null> = {},
  ): Promise<void> {
    await this.post("/internal/v1/rockdev/detector-generation-job-events", {
      eventId: randomUUID(),
      jobId: work.publication.jobId,
      state,
      occurredAt: new Date().toISOString(),
      detail,
    }, "detector API rejected the v4 job event");
  }

  private artifactPath(work: RockdevDetectorGenerationWork, kind:
    "SOURCE_MANIFEST" | "LIDAR_COG" | "LAND_AOI" | "ACCESS_WAYS"): string {
    const artifact = work.artifacts.find((candidate) => candidate.kind === kind);
    if (!artifact) throw new Error(`v4 detector work omitted ${kind}`);
    const path = join(this.config.dataRoot, artifact.objectKey);
    if (!path.startsWith(`${this.config.dataRoot}/`)) {
      throw new Error("v4 detector artifact escaped the worker data root");
    }
    return path;
  }

  private async verifyV4Artifacts(work: RockdevDetectorGenerationWork): Promise<void> {
    for (const artifact of work.artifacts) {
      const maximumBytes = artifact.kind === "LIDAR_COG" ? 64 * 1_073_741_824
        : artifact.kind === "ACCESS_WAYS" ? 512 * 1_048_576
          : artifact.kind === "LAND_AOI" ? 32 * 1_048_576 : MAXIMUM_SOURCE_BYTES;
      const actual = await digestFile(this.artifactPath(work, artifact.kind), maximumBytes);
      if (actual.sha256 !== artifact.sha256 || actual.byteSize !== artifact.byteSize) {
        throw new Error(`${artifact.kind} differs from the immutable v4 job binding`);
      }
    }
  }

  private buildV4Run(
    work: RockdevDetectorGenerationWork,
    generated: z.output<typeof CliffToeGeneratorOutputSchema>,
  ): RockdevDetectorRunV4 {
    const job = work.publication.job;
    const candidates = generated.proposals.map((proposal, index) => {
      const candidateId = deterministicUuid(
        `${job.jobId}:${proposal.stableGridKey}`,
        "cliff-toe-candidate-v4",
      );
      const nms = {
        rank: index + 1,
        evidenceSha256: sha256Canonical({
          rank: index + 1,
          candidateId,
          minimumSeparationMetres: work.profile.configuration.minimumCandidateSeparationMetres,
        }),
      };
      return {
        candidateId,
        location: proposal.location,
        footprint: proposal.footprint,
        candidateKind: "CLIFF_TOE" as const,
        profileId: job.binding.profileId,
        profileDigest: job.binding.profileDigest,
        componentScores: proposal.componentScores,
        weightedScore: proposal.weightedScore,
        sourceCliff: proposal.sourceCliff,
        descent: { ...proposal.descent, traceSha256: proposal.traceSha256 },
        landing: proposal.landing,
        terrainChannels: proposal.terrainChannels,
        nearestWay: proposal.nearestWay,
        reasonCodes: proposal.reasonCodes,
        nms,
      };
    });
    const generatedAt = new Date().toISOString();
    const base = {
      schemaVersion: 4 as const,
      contract: ROCKDEV_DETECTOR_RUN_V4_CONTRACT,
      runId: deterministicUuid(job.jobId, "cliff-toe-run-v4"),
      jobId: job.jobId,
      mode: job.mode,
      binding: job.binding,
      candidates,
      generatedAt,
      candidatesSha256: sha256Canonical(candidates),
    };
    return RockdevDetectorRunV4Schema.parse({
      ...base,
      receiptSha256: sha256Canonical(base),
    });
  }

  private async runV4(work: RockdevDetectorGenerationWork): Promise<boolean> {
    const job = work.publication.job;
    if (sha256Canonical(job) !== work.publication.jobSha256 ||
        sha256Canonical(work.profile.configuration) !== work.profile.configurationSha256) {
      throw new Error("v4 job or generation profile differs from its canonical digest");
    }
    if (work.publication.state === "QUEUED") {
      await this.v4JobEvent(work, "RUNNING", { worker: "terrain-detector-worker-v4" });
    }
    await this.verifyV4Artifacts(work);
    const configurationPath = join(this.config.dataRoot, "runs", `${work.publication.jobSha256}.configuration.json`);
    if (!(await exists(configurationPath))) {
      await writeBytesExclusive(configurationPath, Buffer.from(canonicalJson(work.profile.configuration)));
    } else {
      const retained = await digestFile(configurationPath, 64 * 1024);
      if (retained.sha256 !== work.profile.configurationSha256) {
        throw new Error("retained v4 configuration differs from the immutable profile");
      }
    }
    const generatedPath = join(this.config.dataRoot, "runs", `${work.publication.jobSha256}.cliff-toe.json`);
    if (!(await exists(generatedPath))) {
      await execute(this.config.pythonExecutable, [
        this.config.cliffGeneratorScript,
        "--analysis", this.artifactPath(work, "LIDAR_COG"),
        "--aoi", this.artifactPath(work, "LAND_AOI"),
        "--access", this.artifactPath(work, "ACCESS_WAYS"),
        "--configuration", configurationPath,
        "--output", generatedPath,
      ]);
    }
    const generated = await readJson(generatedPath, MAXIMUM_CANDIDATE_BYTES,
      CliffToeGeneratorOutputSchema);
    const runPath = join(this.config.dataRoot, "runs", `${work.publication.jobSha256}.v4-run.json`);
    let run: RockdevDetectorRunV4;
    if (!(await exists(runPath))) {
      run = this.buildV4Run(work, generated.value);
      await writeBytesExclusive(runPath, Buffer.from(canonicalJson(run)));
    } else {
      run = RockdevDetectorRunV4Schema.parse(JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(await readBounded(runPath, 64 * 1_048_576)),
      ));
      if (run.jobId !== job.jobId || canonicalJson(run.binding) !== canonicalJson(job.binding) ||
          sha256Canonical(run.candidates) !== run.candidatesSha256) {
        throw new Error("retained v4 run differs from the immutable job");
      }
    }
    await this.post(
      "/internal/v1/rockdev/detector-generation-runs",
      run,
      "detector API rejected the v4 run",
    );
    const receiptPath = join(this.config.dataRoot, "receipts", `${work.publication.jobSha256}.v4.json`);
    if (!(await exists(receiptPath))) {
      await writeExclusive(receiptPath, {
        schemaVersion: 4,
        contract: "topomare.rockdev.terrain-detector-receipt.v4",
        jobSha256: work.publication.jobSha256,
        runId: run.runId,
        receiptSha256: run.receiptSha256,
        generatedCandidateSetSha256: generated.sha256,
        submittedAt: new Date().toISOString(),
      });
    }
    return true;
  }

  private async synchronizePublishedJob(): Promise<boolean> {
    const response = await fetch(
      `${this.config.apiOrigin}/internal/v1/rockdev/detector-jobs/next`,
      {
        headers: { authorization: `Bearer ${this.config.importToken}` },
        signal: AbortSignal.timeout(60_000),
      },
    );
    if (response.status === 204) return false;
    if (!response.ok) {
      const detail = await boundedResponseText(response, 16_384);
      throw new Error(`detector API rejected automatic-job retrieval (${response.status}): ${detail}`);
    }
    const publication = RockdevDetectorPublishedJobSchema.parse(
      await boundedResponseJson(response, MAXIMUM_JOB_BYTES * 2),
    );
    const encoded = Buffer.from(canonicalJson(publication.job));
    if (createHash("sha256").update(encoded).digest("hex") !== publication.jobSha256) {
      throw new Error("published automatic job differs from its immutable API digest");
    }
    const path = join(
      this.config.dataRoot,
      "jobs",
      `published-${publication.job.jobId}.job.json`,
    );
    if (await exists(path)) {
      const retained = await digestFile(path, MAXIMUM_JOB_BYTES);
      if (retained.sha256 !== publication.jobSha256) {
        throw new Error("published automatic job conflicts with retained worker content");
      }
      return false;
    }
    await writeBytesExclusive(path, encoded);
    return true;
  }

  private async jobEvent(
    job: TerrainDetectorJobV3,
    jobSha256: string,
    state: "QUEUED" | "STARTED" | "SOURCE_VERIFIED" | "CANDIDATES_GENERATED" |
      "RUN_IMPORTED" | "FEATURES_IMPORTED" | "SUCCEEDED" | "FAILED",
    detail: Record<string, unknown> = {},
  ): Promise<void> {
    await this.post("/internal/v1/rockdev/detector-job-events", {
      schemaVersion: 1,
      contract: ROCKDEV_DETECTOR_JOB_EVENT_CONTRACT,
      eventId: randomUUID(),
      jobId: job.jobId,
      jobSha256,
      state,
      occurredAt: new Date().toISOString(),
      detail,
    }, "detector API rejected the job event");
  }

  private async runV3(
    job: TerrainDetectorJobV3,
    jobSha256: string,
    runPath: string,
  ): Promise<{ run: RockdevDetectorRunImportV2; candidateSetSha256: string } | undefined> {
    const inputsRoot = join(this.config.dataRoot, "inputs");
    await this.jobEvent(job, jobSha256, "QUEUED");
    await this.jobEvent(job, jobSha256, "STARTED");
    const source = await readJson(
      join(inputsRoot, job.sourceFile),
      MAXIMUM_SOURCE_BYTES,
      SourceManifestBindingsSchema,
    );
    if (source.value.sourceReleaseId !== job.sourceReleaseId) {
      throw new Error("v3 job source release differs from the source manifest");
    }
    const analysisPath = join(inputsRoot, job.analysisCogFile);
    const aoiPath = join(inputsRoot, job.aoiFile);
    // Verify the multi-gigabyte COG and the AOI sequentially so a one-shot run
    // never competes with itself for bulk disk bandwidth.
    const analysis = await requireSourceBinding({
      path: analysisPath,
      binding: source.value.privateArtifacts.find((item) => item.fileName === job.analysisCogFile),
      maximumBytes: 64 * 1_073_741_824,
      label: "LiDAR analysis COG",
    });
    const aoi = await requireSourceBinding({
      path: aoiPath,
      binding: source.value.inputs.find((item) =>
        item.kind === "AOI" && item.fileName === job.aoiFile),
      maximumBytes: 32 * 1_048_576,
      label: "terrain candidate AOI",
    });
    const registration = await this.postJson("/internal/v1/rockdev/detector-sources", {
      schemaVersion: 1,
      contract: "topomare.rockdev.detector-source.v1",
      sourceReleaseId: source.value.sourceReleaseId,
      regionId: source.value.regionId,
      provider: source.value.provider,
      dataset: source.value.dataset,
      mapCatalogVersion: source.value.mapCatalogVersion,
      firstObservedAt: source.value.observedAt,
      sourceManifest: {
        fileName: job.sourceFile,
        sha256: source.sha256,
        byteSize: source.bytes.byteLength,
      },
      lidarCog: { fileName: job.analysisCogFile, ...analysis },
      landAoi: { fileName: job.aoiFile, ...aoi },
    }, "detector API rejected the source registration", z.object({
      sourceReleaseId: z.string().uuid(),
      replayed: z.boolean(),
      approved: z.boolean(),
      registeredAt: z.string().datetime({ offset: true }),
    }).strict());
    await this.jobEvent(job, jobSha256, "SOURCE_VERIFIED", {
      sourceManifestSha256: source.sha256,
      lidarCogSha256: analysis.sha256,
      landAoiSha256: aoi.sha256,
    });
    if (!registration.approved) return undefined;

    const candidatesPath = join(this.config.dataRoot, "runs", `${jobSha256}.candidates.json`);
    if (!(await exists(candidatesPath))) {
      await execute(this.config.pythonExecutable, [
        this.config.generatorScript,
        "--analysis", analysisPath,
        "--aoi", aoiPath,
        "--output", candidatesPath,
        "--generated-at", job.generatedAt,
        "--mode", job.mode,
        "--heuristic-threshold", String(job.thresholds.heuristic),
        "--model-threshold", String(job.thresholds.model),
        "--ensemble-threshold", String(job.thresholds.ensemble),
        "--proposal-threshold", String(job.scan.heuristicThreshold),
        "--analysis-resolution-metres", String(job.scan.analysisResolutionMetres),
        "--minimum-separation-metres", String(job.scan.minimumSeparationMetres),
        "--maximum-candidates", String(job.scan.maximumCandidates),
      ]);
    }
    const candidateSet = await readJson(candidatesPath, MAXIMUM_CANDIDATE_BYTES, CandidateSetSchema);
    await this.jobEvent(job, jobSha256, "CANDIDATES_GENERATED", {
      candidateSetSha256: candidateSet.sha256,
      candidateCount: candidateSet.value.candidates.length,
    });

    let model: InputDocument<RockdevCompactCnnModel> | undefined;
    let receipt: InputDocument<RockdevDetectorTrainingReceipt> | undefined;
    if (job.detectorKind === "COMPACT_CNN") {
      model = await readJson(
        join(inputsRoot, job.modelFile),
        MAXIMUM_MODEL_BYTES,
        RockdevCompactCnnModelSchema,
      );
      receipt = await readJson(
        join(inputsRoot, job.trainingReceiptFile),
        MAXIMUM_RECEIPT_BYTES,
        RockdevDetectorTrainingReceiptSchema,
      );
      const canonicalModelSha256 = sha256Canonical(model.value);
      const canonicalReceiptSha256 = sha256Canonical(receipt.value);
      if (
        canonicalModelSha256 !== receipt.value.modelSha256 ||
        job.modelFile !== `model-${canonicalModelSha256}.json` ||
        job.trainingReceiptFile !== `training-${canonicalReceiptSha256}.json`
      ) {
        throw new Error("CNN seed filenames or canonical digests differ from the training receipt");
      }
      model = { ...model, sha256: canonicalModelSha256 };
      receipt = { ...receipt, sha256: canonicalReceiptSha256 };
      await this.post("/internal/v1/rockdev/detector-models", {
        model: model.value,
        receipt: receipt.value,
        receiptSha256: receipt.sha256,
      }, "detector API rejected the immutable compact CNN publication");
    }
    const built = buildDetectorRunV3({
      job,
      jobSha256,
      source: source.value,
      sourceManifestSha256: source.sha256,
      candidateSet: candidateSet.value,
      ...(model ? { model: model.value, modelSha256: model.sha256 } : {}),
      ...(receipt ? {
        trainingReceipt: receipt.value,
        trainingReceiptSha256: receipt.sha256,
      } : {}),
    });
    if (!(await exists(runPath))) await writeExclusive(runPath, built.run);
    const retainedRun = RockdevDetectorRunImportV2Schema.parse(JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(
        await readBounded(runPath, MAXIMUM_RUN_BYTES),
      ),
    ));
    if (retainedRun.manifestSha256 !== built.run.manifestSha256) {
      throw new Error("retained v3 run conflicts with the rebuilt immutable manifest");
    }
    await this.post(
      "/internal/v1/rockdev/detector-runs",
      retainedRun,
      "detector API rejected the owned v3 run",
    );
    await this.jobEvent(job, jobSha256, "RUN_IMPORTED", { runId: retainedRun.runId });
    const batches = detectorFeatureBatches(retainedRun, built.features);
    for (const batch of batches) {
      await this.post(
        "/internal/v1/rockdev/detector-feature-batches",
        batch,
        "detector API rejected a feature batch",
      );
    }
    await this.jobEvent(job, jobSha256, "FEATURES_IMPORTED", {
      runId: retainedRun.runId,
      featureCount: retainedRun.candidates.length,
      batchCount: batches.length,
    });
    return { run: retainedRun, candidateSetSha256: candidateSet.sha256 };
  }

  private async runLegacy(
    job: Exclude<TerrainDetectorJob, TerrainDetectorJobV3>,
    jobSha256: string,
    runPath: string,
  ): Promise<{ run: z.infer<typeof RockdevDetectorRunImportV1Schema>; candidateSetSha256: string }> {
    const inputsRoot = join(this.config.dataRoot, "inputs");
    let candidatesPath: string;
    if (job.schemaVersion === 1) candidatesPath = join(inputsRoot, job.candidatesFile);
    else {
      candidatesPath = join(this.config.dataRoot, "runs", `${jobSha256}.candidates.json`);
      if (!(await exists(candidatesPath))) {
        const source = await readJson(
          join(inputsRoot, job.sourceFile),
          MAXIMUM_SOURCE_BYTES,
          SourceManifestBindingsSchema,
        );
        const analysisPath = join(inputsRoot, job.analysisCogFile);
        const aoiPath = join(inputsRoot, job.aoiFile);
        await requireSourceBinding({
          path: analysisPath,
          binding: source.value.privateArtifacts.find((item) =>
            item.fileName === job.analysisCogFile),
          maximumBytes: 64 * 1_073_741_824,
          label: "LiDAR analysis COG",
        });
        await requireSourceBinding({
          path: aoiPath,
          binding: source.value.inputs.find((item) =>
            item.kind === "AOI" && item.fileName === job.aoiFile),
          maximumBytes: 32 * 1_048_576,
          label: "terrain candidate AOI",
        });
        await execute(this.config.pythonExecutable, [
          this.config.generatorScript,
          "--analysis", analysisPath,
          "--aoi", aoiPath,
          "--output", candidatesPath,
          "--generated-at", job.generatedAt,
          "--mode", job.mode,
          "--heuristic-threshold", String(job.thresholds.heuristic),
          "--model-threshold", String(job.thresholds.model),
          "--ensemble-threshold", String(job.thresholds.ensemble),
          "--proposal-threshold", String(job.proposalThreshold),
          "--analysis-resolution-metres", String(job.analysisResolutionMetres),
          "--minimum-separation-metres", String(job.minimumSeparationMetres),
          "--maximum-candidates", String(job.maximumCandidates),
        ]);
      }
    }
    if (!(await exists(runPath))) {
      await execute(this.config.tsxExecutable, [
        this.config.buildScript,
        "--source", join(inputsRoot, job.sourceFile),
        "--model", join(inputsRoot, job.modelFile),
        "--labels", join(inputsRoot, job.labelsFile),
        "--candidates", candidatesPath,
        "--output", runPath,
      ]);
    }
    const run = RockdevDetectorRunImportV1Schema.parse(JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(
        await readBounded(runPath, MAXIMUM_RUN_BYTES),
      ),
    ));
    await this.post(
      "/internal/v1/rockdev/detector-runs",
      run,
      "detector API rejected the owned historical run",
    );
    return {
      run,
      candidateSetSha256: (await digestFile(candidatesPath, MAXIMUM_CANDIDATE_BYTES)).sha256,
    };
  }

  async runOnce(): Promise<boolean> {
    if (this.config.detectorGenerationEnabled) {
      const v4Work = await this.nextV4Work();
      if (v4Work) {
        try {
          return await this.runV4(v4Work);
        } catch (error) {
          await this.v4JobEvent(v4Work, "FAILED", {
            code: "worker_failure",
            message: (error instanceof Error ? error.message : "unknown worker failure").slice(0, 1_000),
          }).catch(() => undefined);
          throw error;
        }
      }
      const manualWork = await this.nextManualBoulderWork();
      if (manualWork) return this.runManualBoulderWork(manualWork);
    }
    const jobsRoot = join(this.config.dataRoot, "jobs");
    await this.synchronizePublishedJob();
    const entries = (await readdir(jobsRoot, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.endsWith(".job.json"))
      .sort((left, right) => left.name.localeCompare(right.name));
    if (entries.length > 10_000) throw new Error("detector job directory exceeds its file bound");
    for (const entry of entries) {
      const jobBytes = await readBounded(join(jobsRoot, entry.name), MAXIMUM_JOB_BYTES);
      const jobSha256 = createHash("sha256").update(jobBytes).digest("hex");
      const receiptPath = join(this.config.dataRoot, "receipts", `${jobSha256}.json`);
      if (await exists(receiptPath)) continue;
      const job = TerrainDetectorJobSchema.parse(JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(jobBytes),
      ));
      const runPath = join(this.config.dataRoot, "runs", `${jobSha256}.json`);
      try {
        const result = job.schemaVersion === 3
          ? await this.runV3(job, jobSha256, runPath)
          : await this.runLegacy(job, jobSha256, runPath);
        if (!result) return false;
        if (job.schemaVersion === 3) {
          await this.jobEvent(job, jobSha256, "SUCCEEDED", { runId: result.run.runId });
        }
        await writeExclusive(receiptPath, {
          schemaVersion: job.schemaVersion === 3 ? 2 : 1,
          contract: job.schemaVersion === 3
            ? "topomare.rockdev.terrain-detector-receipt.v2"
            : "topomare.rockdev.terrain-detector-receipt.v1",
          jobSha256,
          runId: result.run.runId,
          manifestSha256: result.run.manifestSha256,
          candidateSetSha256: result.candidateSetSha256,
          submittedAt: new Date().toISOString(),
        });
        return true;
      } catch (error) {
        if (job.schemaVersion === 3) {
          await this.jobEvent(job, jobSha256, "FAILED", {
            code: "worker_failure",
            message: (error instanceof Error ? error.message : "unknown worker failure").slice(0, 1_000),
          }).catch(() => undefined);
        }
        throw error;
      }
    }
    return false;
  }
}
