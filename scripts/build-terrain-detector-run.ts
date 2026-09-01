import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  canonicalJson,
  GeoJsonPointSchema,
  IsoDateTimeSchema,
  NonEmptyIdentifierSchema,
  ROCKDEV_DETECTOR_RUN_CONTRACT,
  RockdevDetectorRunImportV1Schema,
  RockdevGeoJsonPolygonSchema,
  UuidSchema,
  type RockdevDetectorCandidateV1,
  type RockdevDetectorRunImportV1,
} from "@topomare/rockdev-contracts";
import { z } from "zod";
import { GeospatialSourceEvidenceKindSchema } from "./lib/geospatial-source-evidence.js";

const INPUT_SIZE = 16;
const CHANNEL_SIZE = INPUT_SIZE * INPUT_SIZE;
const MAXIMUM_INPUT_BYTES = 256 * 1024 * 1024;
const ChannelSchema = z.array(z.number().finite().min(-1).max(1)).length(CHANNEL_SIZE);

const TerrainPatchSchema = z.object({
  location: GeoJsonPointSchema,
  footprint: RockdevGeoJsonPolygonSchema,
  candidateKind: z.enum(["BOULDER_CLUSTER", "CLIFF_OUTCROP", "TALUS"]),
  channels: z.object({
    slope: ChannelSchema,
    roughness: ChannelSchema,
    localRelief: ChannelSchema,
    curvature: ChannelSchema,
  }).strict(),
}).strict();
type TerrainPatch = z.infer<typeof TerrainPatchSchema>;

const SourceManifestSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal("topomare.rockdev.geospatial-source.v1"),
  sourceReleaseId: UuidSchema,
  regionId: NonEmptyIdentifierSchema,
  provider: z.string().trim().min(1).max(120),
  dataset: z.string().trim().min(1).max(240),
  mapCatalogVersion: NonEmptyIdentifierSchema,
  observedAt: IsoDateTimeSchema,
  inputs: z.array(z.object({
    kind: z.enum(["AOI", "LIDAR", "LIDAR_DTM", "BASE_DTM", "SATELLITE", "IMAGERY", "OSM_PBF"]),
    fileName: z.string().trim().min(1).max(255),
    sha256: z.string().regex(/^[a-f0-9]{64}$/u),
    byteSize: z.number().int().positive().max(64 * 1_073_741_824),
  }).strict()).min(2).max(5_000),
  evidence: z.array(z.object({
    kind: GeospatialSourceEvidenceKindSchema,
    fileName: z.string().trim().min(1).max(255),
    sha256: z.string().regex(/^[a-f0-9]{64}$/u),
    byteSize: z.number().int().positive().max(64 * 1_073_741_824),
  }).strict()).min(1).max(64).optional(),
  artifacts: z.array(z.object({
    fileName: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}\.(?:pmtiles|pbf)$/u),
    sha256: z.string().regex(/^[a-f0-9]{64}$/u),
    byteSize: z.number().int().positive().max(64 * 1_073_741_824),
  }).strict()).min(3).max(16),
  privateArtifacts: z.array(z.object({
    fileName: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}\.(?:tif|tiff)$/u),
    sha256: z.string().regex(/^[a-f0-9]{64}$/u),
    byteSize: z.number().int().positive().max(64 * 1_073_741_824),
  }).strict()).max(8).optional(),
}).strict().superRefine((source, context) => {
  if (!source.inputs.some((input) => input.kind === "AOI")) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["inputs"],
      message: "terrain detector provenance requires the AOI input",
    });
  }
  if (!source.inputs.some((input) => input.kind === "LIDAR" || input.kind === "LIDAR_DTM")) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["inputs"],
      message: "terrain detector provenance requires a LiDAR source input",
    });
  }
});

const FilterSchema = z.object({
  bias: z.number().finite().min(-100).max(100),
  kernels: z.object({
    slope: z.array(z.number().finite().min(-100).max(100)).length(9),
    roughness: z.array(z.number().finite().min(-100).max(100)).length(9),
    localRelief: z.array(z.number().finite().min(-100).max(100)).length(9),
    curvature: z.array(z.number().finite().min(-100).max(100)).length(9),
  }).strict(),
}).strict();

const CompactCnnSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal("topomare.rockdev.terrain-cnn.v1"),
  modelVersion: NonEmptyIdentifierSchema,
  inputSize: z.literal(INPUT_SIZE),
  channelOrder: z.tuple([
    z.literal("slope"), z.literal("roughness"),
    z.literal("localRelief"), z.literal("curvature"),
  ]),
  filters: z.array(FilterSchema).min(1).max(32),
  denseWeights: z.array(z.number().finite().min(-100).max(100)).min(1).max(32),
  denseBias: z.number().finite().min(-100).max(100),
}).strict().refine((model) => model.filters.length === model.denseWeights.length, {
  message: "compact CNN dense weights must match the convolution filter count",
});
type CompactCnn = z.infer<typeof CompactCnnSchema>;

const LabelSetSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal("topomare.rockdev.terrain-label-set.v1"),
  labels: z.array(TerrainPatchSchema.extend({ truth: z.boolean() }).strict()).max(100_000),
}).strict();

const CandidateSetSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal("topomare.rockdev.terrain-candidates.v1"),
  mode: z.enum(["SHADOW", "AUTO_CREATE"]),
  generatedAt: IsoDateTimeSchema,
  thresholds: z.object({
    heuristic: z.number().min(0).max(1),
    model: z.number().min(0).max(1),
    ensemble: z.number().min(0).max(1),
  }).strict(),
  candidates: z.array(TerrainPatchSchema).max(100_000),
}).strict();

interface InputDocument<T> { value: T; sha256: string }

async function readBoundedJson<T>(path: string, schema: z.ZodType<T>): Promise<InputDocument<T>> {
  if (!isAbsolute(path) || resolve(path) !== path) {
    throw new Error("terrain detector inputs must use absolute normalized paths");
  }
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size < 2 || metadata.size > MAXIMUM_INPUT_BYTES) {
      throw new Error("terrain detector input is not one bounded regular file");
    }
    const bytes = await handle.readFile();
    const json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return { value: schema.parse(json), sha256: createHash("sha256").update(bytes).digest("hex") };
  } finally {
    await handle.close().catch(() => undefined);
  }
}

function channelMean(values: number[], absolute = false): number {
  return values.reduce((sum, value) => sum + (absolute ? Math.abs(value) : value), 0) /
    values.length;
}

export function terrainHeuristic(patch: TerrainPatch): {
  score: number;
  reasonCodes: string[];
} {
  const slope = Math.max(0, channelMean(patch.channels.slope));
  const roughness = Math.max(0, channelMean(patch.channels.roughness));
  const localRelief = Math.max(0, channelMean(patch.channels.localRelief));
  const curvature = channelMean(patch.channels.curvature, true);
  const score = Math.max(0, Math.min(1,
    slope * 0.25 + roughness * 0.3 + localRelief * 0.3 + curvature * 0.15));
  const reasonCodes = [
    ...(slope >= 0.5 ? ["steep-surface"] : []),
    ...(roughness >= 0.5 ? ["high-roughness"] : []),
    ...(localRelief >= 0.5 ? ["local-relief"] : []),
    ...(curvature >= 0.45 ? ["terrain-curvature"] : []),
  ];
  return { score, reasonCodes: reasonCodes.length > 0 ? reasonCodes : ["terrain-ensemble"] };
}

export function compactCnnProbability(model: CompactCnn, patch: TerrainPatch): number {
  const activations = model.filters.map((filter) => {
    let total = 0;
    let positions = 0;
    for (let y = 1; y < INPUT_SIZE - 1; y += 1) {
      for (let x = 1; x < INPUT_SIZE - 1; x += 1) {
        let value = filter.bias;
        for (const channel of model.channelOrder) {
          const values = patch.channels[channel];
          const kernel = filter.kernels[channel];
          for (let kernelY = -1; kernelY <= 1; kernelY += 1) {
            for (let kernelX = -1; kernelX <= 1; kernelX += 1) {
              value += values[(y + kernelY) * INPUT_SIZE + x + kernelX]! *
                kernel[(kernelY + 1) * 3 + kernelX + 1]!;
            }
          }
        }
        total += Math.max(0, value);
        positions += 1;
      }
    }
    return total / positions;
  });
  const logit = activations.reduce(
    (sum, activation, index) => sum + activation * model.denseWeights[index]!,
    model.denseBias,
  );
  return 1 / (1 + Math.exp(-Math.max(-40, Math.min(40, logit))));
}

function scorePatch(model: CompactCnn, patch: TerrainPatch) {
  const heuristic = terrainHeuristic(patch);
  const modelScore = compactCnnProbability(model, patch);
  return {
    heuristicScore: heuristic.score,
    modelScore,
    ensembleScore: heuristic.score * 0.45 + modelScore * 0.55,
    reasonCodes: [...heuristic.reasonCodes, "compact-cnn"],
  };
}

function passes(
  score: ReturnType<typeof scorePatch>,
  thresholds: z.infer<typeof CandidateSetSchema>["thresholds"],
): boolean {
  return score.heuristicScore >= thresholds.heuristic &&
    score.modelScore >= thresholds.model && score.ensembleScore >= thresholds.ensemble;
}

function deterministicUuid(purpose: string, value: unknown): string {
  const bytes = createHash("sha256").update(`${purpose}\0${canonicalJson(value)}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function buildDetectorRun(input: {
  source: z.infer<typeof SourceManifestSchema>;
  sourceSha256: string;
  model: CompactCnn;
  modelSha256: string;
  labels: z.infer<typeof LabelSetSchema>;
  labelSetSha256: string;
  candidateSet: z.infer<typeof CandidateSetSchema>;
}): RockdevDetectorRunImportV1 {
  const predictedLabels = input.labels.labels.map((label) => ({
    truth: label.truth,
    predicted: passes(scorePatch(input.model, label), input.candidateSet.thresholds),
  })).filter((label) => label.predicted);
  const truePositives = predictedLabels.filter((label) => label.truth).length;
  const validation = {
    sampleSize: predictedLabels.length,
    truePositives,
    precision: predictedLabels.length === 0 ? 0 : truePositives / predictedLabels.length,
  };
  const candidates: RockdevDetectorCandidateV1[] = input.candidateSet.candidates.flatMap((patch) => {
    const score = scorePatch(input.model, patch);
    if (!passes(score, input.candidateSet.thresholds)) return [];
    return [{
      candidateId: deterministicUuid("terrain-candidate", {
        sourceReleaseId: input.source.sourceReleaseId,
        location: patch.location,
        candidateKind: patch.candidateKind,
      }),
      location: patch.location,
      footprint: patch.footprint,
      candidateKind: patch.candidateKind,
      ...score,
    }];
  });
  const runId = deterministicUuid("terrain-detector-run", {
    sourceReleaseId: input.source.sourceReleaseId,
    modelVersion: input.model.modelVersion,
    labelSetSha256: input.labelSetSha256,
    generatedAt: input.candidateSet.generatedAt,
    mode: input.candidateSet.mode,
  });
  const payload = {
    schemaVersion: 1 as const,
    contract: ROCKDEV_DETECTOR_RUN_CONTRACT,
    runId,
    mode: input.candidateSet.mode,
    regionId: input.source.regionId,
    sourceReleaseId: input.source.sourceReleaseId,
    sourceProvider: input.source.provider,
    sourceDataset: input.source.dataset,
    sourceManifestSha256: input.sourceSha256,
    mapCatalogVersion: input.source.mapCatalogVersion,
    modelVersion: input.model.modelVersion,
    modelSha256: input.modelSha256,
    labelSetSha256: input.labelSetSha256,
    generatedAt: input.candidateSet.generatedAt,
    validation,
    thresholds: input.candidateSet.thresholds,
    candidates,
  };
  return RockdevDetectorRunImportV1Schema.parse({
    ...payload,
    manifestSha256: createHash("sha256").update(canonicalJson(payload)).digest("hex"),
  });
}

async function main(): Promise<void> {
  const arguments_ = process.argv.slice(2);
  const expected = ["--source", "--model", "--labels", "--candidates", "--output"];
  if (arguments_.length !== expected.length * 2 ||
      expected.some((flag, index) => arguments_[index * 2] !== flag)) {
    throw new Error(
      "usage: build-terrain-detector-run.ts --source /abs/source.json --model /abs/model.json --labels /abs/labels.json --candidates /abs/candidates.json --output /abs/run.json",
    );
  }
  const [source, model, labels, candidateSet] = await Promise.all([
    readBoundedJson(arguments_[1]!, SourceManifestSchema),
    readBoundedJson(arguments_[3]!, CompactCnnSchema),
    readBoundedJson(arguments_[5]!, LabelSetSchema),
    readBoundedJson(arguments_[7]!, CandidateSetSchema),
  ]);
  const run = buildDetectorRun({
    source: source.value,
    sourceSha256: source.sha256,
    model: model.value,
    modelSha256: model.sha256,
    labels: labels.value,
    labelSetSha256: labels.sha256,
    candidateSet: candidateSet.value,
  });
  const outputPath = arguments_[9]!;
  if (!isAbsolute(outputPath) || resolve(outputPath) !== outputPath) {
    throw new Error("terrain detector output path must be absolute and normalized");
  }
  const output = await open(
    outputPath,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    await output.writeFile(`${JSON.stringify(run)}\n`);
    await output.sync();
  } finally {
    await output.close();
  }
  process.stdout.write(`built detector run ${run.runId} with ${run.candidates.length} candidates\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await main();
}
