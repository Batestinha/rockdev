import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { open, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  canonicalJson,
  ROCKDEV_DETECTOR_RUN_V4_CONTRACT,
  RockdevDetectorGenerationWorkSchema,
  RockdevManualBoulderExtractionWorkSchema,
  RockdevManualBoulderFeatureEvidenceSchema,
  RockdevDetectorRunV4Schema,
  RockdevNearestWayEvidenceSchema,
  RockdevTerrainChannelsSchema,
  type RockdevDetectorGenerationWork,
  type RockdevManualBoulderExtractionWork,
  type RockdevManualBoulderFeatureEvidence,
  type RockdevDetectorRunV4,
} from "@topomare/rockdev-contracts";
import { z } from "zod";
import type { TerrainDetectorWorkerConfig } from "./config.js";
import { NationalDetectorWorker } from "./national-worker.js";

const MAXIMUM_JOB_BYTES = 64 * 1024;
const MAXIMUM_CANDIDATE_BYTES = 256 * 1024 * 1024;
const MAXIMUM_SOURCE_BYTES = 16 * 1024 * 1024;
const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);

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

  private async runLegacy():Promise<boolean> {
    const manualWork=await this.nextManualBoulderWork();
    if(manualWork)return this.runManualBoulderWork(manualWork);
    const work=await this.nextV4Work();if(!work)return false;
    try{return await this.runV4(work);}catch(error){
      await this.v4JobEvent(work,"FAILED",{code:"worker_failure",message:"terrain detector work failed"}).catch(()=>undefined);throw error;
    }
  }
  async runOnce(): Promise<boolean> {
    if(!this.config.detectorGenerationEnabled)return false;
    // Persist rotation across host-admitted one-shot containers. A busy scan
    // queue must not starve independent examples, training or retained work.
    const path=join(this.config.dataRoot,"worker-rotation.json");let cursor=0;
    try{const stored=JSON.parse((await readBounded(path,1024)).toString("utf8"));
      if(!Number.isInteger(stored.next)||stored.next<0||stored.next>5)throw new Error("invalid detector work rotation");cursor=stored.next;
    }catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")throw e;}
    const national=new NationalDetectorWorker(this.config);
    const work=[()=>national.runOnce(),()=>this.runLegacy(),()=>national.runLearning("manual"),()=>national.runLearning("training"),()=>national.runAcquisition(),()=>national.runRanking()];
    for(let offset=0;offset<work.length;offset++) {
      const index=(cursor+offset)%work.length,temporary=path+".partial";
      await rm(temporary,{force:true});
      const h=await open(temporary,constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW|constants.O_WRONLY,0o600);
      try{await h.writeFile(JSON.stringify({next:(index+1)%work.length}));await h.sync();}finally{await h.close();}
      await rename(temporary,path);
      if(await work[index]!())return true;
    }
    return false;
  }
}
