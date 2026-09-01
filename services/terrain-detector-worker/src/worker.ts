import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { RockdevDetectorRunImportV1Schema } from "@topomare/rockdev-contracts";
import { z } from "zod";
import type { TerrainDetectorWorkerConfig } from "./config.js";

const MAXIMUM_JOB_BYTES = 64 * 1024;
const MAXIMUM_RUN_BYTES = 16 * 1024 * 1024;
const MAXIMUM_CANDIDATE_BYTES = 256 * 1024 * 1024;
const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
const JsonFileNameSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}\.json$/u);
const CogFileNameSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}\.cog\.tif$/u);
const GeoJsonFileNameSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}\.geojson$/u);
const ThresholdsSchema = z.object({
  heuristic: z.number().min(0).max(1),
  model: z.number().min(0).max(1),
  ensemble: z.number().min(0).max(1),
}).strict();
const DetectorJobV1Schema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal("topomare.rockdev.terrain-detector-job.v1"),
  sourceFile: JsonFileNameSchema,
  modelFile: JsonFileNameSchema,
  labelsFile: JsonFileNameSchema,
  candidatesFile: JsonFileNameSchema,
}).strict();
const DetectorJobV2Schema = z.object({
  schemaVersion: z.literal(2),
  contract: z.literal("topomare.rockdev.terrain-detector-job.v2"),
  sourceFile: JsonFileNameSchema,
  modelFile: JsonFileNameSchema,
  labelsFile: JsonFileNameSchema,
  analysisCogFile: CogFileNameSchema,
  aoiFile: GeoJsonFileNameSchema,
  generatedAt: z.string().datetime({ offset: true }),
  mode: z.enum(["SHADOW", "AUTO_CREATE"]),
  thresholds: ThresholdsSchema,
  proposalThreshold: z.number().min(0).max(1).default(0.35),
  analysisResolutionMetres: z.number().min(1).max(8).default(2),
  minimumSeparationMetres: z.number().min(4).max(100).default(12),
  maximumCandidates: z.number().int().min(1).max(10_000).default(5_000),
}).strict();
const DetectorJobSchema = z.discriminatedUnion("schemaVersion", [
  DetectorJobV1Schema, DetectorJobV2Schema,
]);
const SourceManifestBindingsSchema = z.object({
  inputs: z.array(z.object({
    kind: z.string(), fileName: z.string(), sha256: Sha256Schema,
    byteSize: z.number().int().positive(),
  }).passthrough()),
  privateArtifacts: z.array(z.object({
    fileName: z.string(), sha256: Sha256Schema, byteSize: z.number().int().positive(),
  }).passthrough()),
}).passthrough();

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
  sha256: string; byteSize: number;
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
}): Promise<void> {
  if (!input.binding) throw new Error(`${input.label} is absent from the immutable source manifest`);
  const actual = await digestFile(input.path, input.maximumBytes);
  if (actual.sha256 !== input.binding.sha256 || actual.byteSize !== input.binding.byteSize) {
    throw new Error(`${input.label} differs from the immutable source manifest`);
  }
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
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes).slice(0, 1_000);
}

export class TerrainDetectorWorker {
  constructor(private readonly config: TerrainDetectorWorkerConfig) {}

  async runOnce(): Promise<boolean> {
    const jobsRoot = join(this.config.dataRoot, "jobs");
    const entries = (await readdir(jobsRoot, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.endsWith(".job.json"))
      .sort((left, right) => left.name.localeCompare(right.name));
    if (entries.length > 10_000) throw new Error("detector job directory exceeds its file bound");
    for (const entry of entries) {
      const jobBytes = await readBounded(join(jobsRoot, entry.name), MAXIMUM_JOB_BYTES);
      const jobSha256 = createHash("sha256").update(jobBytes).digest("hex");
      const receiptPath = join(this.config.dataRoot, "receipts", `${jobSha256}.json`);
      if (await exists(receiptPath)) continue;
      const job = DetectorJobSchema.parse(JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(jobBytes),
      ));
      const inputsRoot = join(this.config.dataRoot, "inputs");
      const runPath = join(this.config.dataRoot, "runs", `${jobSha256}.json`);
      let candidatesPath: string;
      if (job.schemaVersion === 1) candidatesPath = join(inputsRoot, job.candidatesFile);
      else {
        candidatesPath = join(this.config.dataRoot, "runs", `${jobSha256}.candidates.json`);
        if (!(await exists(candidatesPath))) {
          const sourceBytes = await readBounded(join(inputsRoot, job.sourceFile), MAXIMUM_CANDIDATE_BYTES);
          const source = SourceManifestBindingsSchema.parse(JSON.parse(
            new TextDecoder("utf-8", { fatal: true }).decode(sourceBytes),
          ));
          const analysisPath = join(inputsRoot, job.analysisCogFile);
          const aoiPath = join(inputsRoot, job.aoiFile);
          await Promise.all([
            requireSourceBinding({
              path: analysisPath,
              binding: source.privateArtifacts.find((item) => item.fileName === job.analysisCogFile),
              maximumBytes: 64 * 1_073_741_824,
              label: "LiDAR analysis COG",
            }),
            requireSourceBinding({
              path: aoiPath,
              binding: source.inputs.find((item) =>
                item.kind === "AOI" && item.fileName === job.aoiFile),
              maximumBytes: 32 * 1_048_576,
              label: "terrain candidate AOI",
            }),
          ]);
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
      const runBytes = await readBounded(runPath, MAXIMUM_RUN_BYTES);
      const candidateSetSha256 = (await digestFile(candidatesPath, MAXIMUM_CANDIDATE_BYTES)).sha256;
      const run = RockdevDetectorRunImportV1Schema.parse(JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(runBytes),
      ));
      const response = await fetch(`${this.config.apiOrigin}/internal/v1/rockdev/detector-runs`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.config.importToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(run),
        signal: AbortSignal.timeout(60_000),
      });
      if (!response.ok) {
        const detail = await boundedResponseText(response, 16_384);
        throw new Error(`detector API rejected owned run (${response.status}): ${detail}`);
      }
      const receipt = JSON.stringify({
        schemaVersion: 1,
        contract: "topomare.rockdev.terrain-detector-receipt.v1",
        jobSha256,
        runId: run.runId,
        manifestSha256: run.manifestSha256,
        candidateSetSha256,
        submittedAt: new Date().toISOString(),
      });
      const output = await open(
        receiptPath,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600,
      );
      try {
        await output.writeFile(`${receipt}\n`);
        await output.sync();
      } finally { await output.close(); }
      return true;
    }
    return false;
  }
}
