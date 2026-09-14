import { z } from "zod";
import {
  GeoJsonPointSchema,
  IsoDateTimeSchema,
  NonEmptyIdentifierSchema,
  Sha256Schema,
  UuidSchema,
} from "./common.js";
import {
  RockdevDetectorCandidateV1Schema,
  RockdevGeoJsonPolygonSchema,
} from "./rockdev-map.js";

export const ROCKDEV_DETECTOR_RUN_V2_CONTRACT =
  "topomare.rockdev.detector-run.v2" as const;
export const ROCKDEV_DETECTOR_SOURCE_CONTRACT =
  "topomare.rockdev.detector-source.v1" as const;
export const ROCKDEV_DETECTOR_FEATURE_BATCH_CONTRACT =
  "topomare.rockdev.detector-feature-batch.v1" as const;
export const ROCKDEV_DETECTOR_JOB_EVENT_CONTRACT =
  "topomare.rockdev.detector-job-event.v1" as const;
export const ROCKDEV_DETECTOR_TRAINING_RECEIPT_CONTRACT =
  "topomare.rockdev.detector-training-receipt.v1" as const;

export const ROCKDEV_ARRABIDA_DETECTOR_SOURCE = Object.freeze({
  sourceReleaseId: "81b5b6d3-a4c1-4814-8c68-9457708ae616",
  sourceManifest: {
    fileName: "arrabida-source-manifest.json",
    sha256: "56ad6f122b1488a603b42ac0c605f8b62a5cfa2405b481700b3bea982f68a051",
  },
  lidarCog: {
    fileName: "arrabida-lidar-analysis-v2.cog.tif",
    byteSize: 4_613_384_025,
    sha256: "c3e4b31d2af3c37063aac7a804860d2faf3628df34eb970d2e59aeefe94a8866",
  },
  landAoi: {
    fileName: "arrabida-land.geojson",
    byteSize: 377_445,
    sha256: "40e16eac6d791519e12c57d40f01346d16dda77be2d431e8734704a95bb7fc92",
  },
  accessWays: {
    fileName: "arrabida-access-ways-v1.geojson",
    byteSize: 3_306_382,
    sha256: "3a3423b7c40580bdf7c85100410bad00882628ef226b48bd86a6d9b894d01eae",
  },
  bootstrapJob: { fileName: "arrabida-bootstrap-v3.job.json" },
} as const);

export const RockdevDetectorKindSchema = z.enum([
  "HEURISTIC_BOOTSTRAP",
  "COMPACT_CNN",
]);
export type RockdevDetectorKind = z.infer<typeof RockdevDetectorKindSchema>;

export const RockdevDetectorCandidateKindSchema = z.enum([
  "BOULDER_CLUSTER",
  "CLIFF_OUTCROP",
  "TALUS",
]);
export type RockdevDetectorCandidateKind = z.infer<
  typeof RockdevDetectorCandidateKindSchema
>;

export const RockdevDetectorMapKindSchema = z.union([
  RockdevDetectorKindSchema,
  z.literal("CLIFF_TOE_APRON"),
]);
export const RockdevDetectorMapCandidateKindSchema = z.union([
  RockdevDetectorCandidateKindSchema,
  z.literal("CLIFF_TOE"),
]);
export type RockdevDetectorMapCandidateKind = z.infer<
  typeof RockdevDetectorMapCandidateKindSchema
>;

const FileNameSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/u);
const JsonFileNameSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}\.json$/u);
const CogFileNameSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}\.cog\.tif$/u);
const GeoJsonFileNameSchema = z.string().regex(
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}\.geojson$/u,
);

export const RockdevDetectorThresholdsSchema = z.object({
  heuristic: z.literal(0.35),
  model: z.literal(0.5),
  ensemble: z.literal(0.55),
}).strict();
export type RockdevDetectorThresholds = z.infer<typeof RockdevDetectorThresholdsSchema>;

export const RockdevDetectorScanParametersSchema = z.object({
  analysisResolutionMetres: z.number().finite().min(1).max(8).default(2),
  heuristicThreshold: z.number().finite().min(0).max(1).default(0.35),
  minimumSeparationMetres: z.number().finite().min(4).max(100).default(12),
  maximumCandidates: z.number().int().min(1).max(10_000).default(5_000),
}).strict();
export type RockdevDetectorScanParameters = z.infer<
  typeof RockdevDetectorScanParametersSchema
>;

const TerrainChannelSchema = z.array(z.number().finite().min(-1).max(1)).length(256);
export const RockdevTerrainChannelsSchema = z.object({
  slope: TerrainChannelSchema,
  roughness: TerrainChannelSchema,
  localRelief: TerrainChannelSchema,
  curvature: TerrainChannelSchema,
}).strict();
export type RockdevTerrainChannels = z.infer<typeof RockdevTerrainChannelsSchema>;

export const RockdevTerrainPatchSchema = z.object({
  location: GeoJsonPointSchema,
  footprint: RockdevGeoJsonPolygonSchema,
  candidateKind: RockdevDetectorCandidateKindSchema,
  channels: RockdevTerrainChannelsSchema,
}).strict();
export type RockdevTerrainPatch = z.infer<typeof RockdevTerrainPatchSchema>;

export const RockdevDetectorCandidateV2Schema = RockdevDetectorCandidateV1Schema
  .omit({ modelScore: true })
  .extend({
    stableKey: Sha256Schema,
    modelScore: z.number().finite().min(0).max(1).optional(),
  })
  .strict();
export type RockdevDetectorCandidateV2 = z.infer<typeof RockdevDetectorCandidateV2Schema>;

const DetectorRunV2BaseSchema = z.object({
  schemaVersion: z.literal(2),
  contract: z.literal(ROCKDEV_DETECTOR_RUN_V2_CONTRACT),
  runId: UuidSchema,
  jobId: UuidSchema,
  mode: z.enum(["SHADOW", "AUTO_CREATE"]),
  regionId: NonEmptyIdentifierSchema,
  sourceReleaseId: UuidSchema,
  sourceProvider: z.string().trim().min(1).max(120),
  sourceDataset: z.string().trim().min(1).max(240),
  sourceManifestSha256: Sha256Schema,
  mapCatalogVersion: NonEmptyIdentifierSchema,
  generatedAt: IsoDateTimeSchema,
  thresholds: RockdevDetectorThresholdsSchema,
  validation: z.object({
    predictedPositives: z.number().int().nonnegative().max(1_000_000),
    truePositives: z.number().int().nonnegative().max(1_000_000),
    precision: z.number().min(0).max(1),
  }).strict(),
  candidates: z.array(RockdevDetectorCandidateV2Schema).max(10_000),
  manifestSha256: Sha256Schema,
}).strict();

const BootstrapDetectorRunV2Schema = DetectorRunV2BaseSchema.extend({
  detectorKind: z.literal("HEURISTIC_BOOTSTRAP"),
  mode: z.literal("SHADOW"),
}).strict();

const CnnDetectorRunV2Schema = DetectorRunV2BaseSchema.extend({
  detectorKind: z.literal("COMPACT_CNN"),
  modelVersion: NonEmptyIdentifierSchema,
  modelSha256: Sha256Schema,
  snapshotSha256: Sha256Schema,
  trainingReceiptSha256: Sha256Schema,
}).strict();

export const RockdevDetectorRunImportV2Schema = z.discriminatedUnion("detectorKind", [
  BootstrapDetectorRunV2Schema,
  CnnDetectorRunV2Schema,
]).superRefine((run, context) => {
  if (run.validation.truePositives > run.validation.predictedPositives) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["validation", "truePositives"],
      message: "true positives cannot exceed predicted holdout positives",
    });
  }
  const precision = run.validation.predictedPositives === 0
    ? 0
    : run.validation.truePositives / run.validation.predictedPositives;
  if (Math.abs(precision - run.validation.precision) > 1e-12) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["validation", "precision"],
      message: "declared precision differs from the holdout confusion counts",
    });
  }
  if (
    run.detectorKind === "HEURISTIC_BOOTSTRAP" &&
    (run.validation.predictedPositives !== 0 || run.validation.truePositives !== 0 ||
      run.validation.precision !== 0)
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["validation"],
      message: "heuristic bootstrap runs cannot claim model validation",
    });
  }
  if (
    run.mode === "AUTO_CREATE" &&
    (run.detectorKind !== "COMPACT_CNN" || run.validation.predictedPositives < 100 ||
      run.validation.precision < 0.75)
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["mode"],
      message: "automatic creation requires an eligible compact CNN holdout result",
    });
  }
  const ids = new Set<string>();
  const stableKeys = new Set<string>();
  for (const [index, candidate] of run.candidates.entries()) {
    if (ids.has(candidate.candidateId) || stableKeys.has(candidate.stableKey)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["candidates", index],
        message: "candidate IDs and stable keys must be unique within a run",
      });
    }
    ids.add(candidate.candidateId);
    stableKeys.add(candidate.stableKey);
    if (candidate.heuristicScore < run.thresholds.heuristic) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["candidates", index, "heuristicScore"],
        message: "published candidates must pass the heuristic threshold",
      });
    }
    if (
      run.detectorKind === "COMPACT_CNN" &&
      (candidate.modelScore === undefined || candidate.modelScore < run.thresholds.model ||
        candidate.ensembleScore < run.thresholds.ensemble)
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["candidates", index],
        message: "CNN candidates must pass the fixed model and ensemble thresholds",
      });
    }
  }
});
export type RockdevDetectorRunImportV2 = z.infer<typeof RockdevDetectorRunImportV2Schema>;

export const RockdevDetectorArtifactBindingSchema = z.object({
  fileName: FileNameSchema,
  sha256: Sha256Schema,
  byteSize: z.number().int().positive().max(64 * 1_073_741_824),
}).strict();

export const RockdevDetectorSourceRegistrationSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal(ROCKDEV_DETECTOR_SOURCE_CONTRACT),
  sourceReleaseId: UuidSchema,
  regionId: NonEmptyIdentifierSchema,
  provider: z.string().trim().min(1).max(120),
  dataset: z.string().trim().min(1).max(240),
  mapCatalogVersion: NonEmptyIdentifierSchema,
  firstObservedAt: IsoDateTimeSchema,
  sourceManifest: RockdevDetectorArtifactBindingSchema,
  lidarCog: RockdevDetectorArtifactBindingSchema,
  landAoi: RockdevDetectorArtifactBindingSchema,
}).strict().superRefine((source, context) => {
  const names = [source.sourceManifest.fileName, source.lidarCog.fileName, source.landAoi.fileName];
  if (new Set(names).size !== names.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["sourceManifest"], message: "source artifact filenames must be unique" });
  }
});
export type RockdevDetectorSourceRegistration = z.infer<
  typeof RockdevDetectorSourceRegistrationSchema
>;

export const RockdevDetectorSourceViewSchema = z.object({
  sourceReleaseId: UuidSchema,
  regionId: NonEmptyIdentifierSchema,
  provider: z.string().trim().min(1).max(120),
  dataset: z.string().trim().min(1).max(240),
  manifestSha256: Sha256Schema,
  mapCatalogVersion: NonEmptyIdentifierSchema,
  firstObservedAt: IsoDateTimeSchema,
  approvedAt: IsoDateTimeSchema.optional(),
  artifacts: z.array(z.object({
    kind: z.enum(["SOURCE_MANIFEST", "LIDAR_COG", "LAND_AOI"]),
    fileName: FileNameSchema,
    sha256: Sha256Schema,
    byteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  }).strict()).max(3),
}).strict();
export const RockdevDetectorSourcesResponseSchema = z.object({
  sources: z.array(RockdevDetectorSourceViewSchema).max(100),
}).strict();
export type RockdevDetectorSourceView = z.infer<typeof RockdevDetectorSourceViewSchema>;
export type RockdevDetectorSourcesResponse = z.infer<
  typeof RockdevDetectorSourcesResponseSchema
>;

export const RockdevDetectorSourceApprovalV2RequestSchema = z.object({
  schemaVersion: z.literal(2),
  sourceReleaseId: UuidSchema,
  manifestSha256: Sha256Schema,
  reason: z.string().trim().min(1).max(2_000),
}).strict();
export type RockdevDetectorSourceApprovalV2Request = z.infer<
  typeof RockdevDetectorSourceApprovalV2RequestSchema
>;

export const RockdevDetectorFeatureBatchItemSchema = z.object({
  candidateId: UuidSchema,
  featureSha256: Sha256Schema,
  channels: RockdevTerrainChannelsSchema,
}).strict();
export const RockdevDetectorFeatureBatchSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal(ROCKDEV_DETECTOR_FEATURE_BATCH_CONTRACT),
  batchId: UuidSchema,
  runId: UuidSchema,
  batchIndex: z.number().int().min(0).max(100_000),
  items: z.array(RockdevDetectorFeatureBatchItemSchema).min(1).max(250),
  payloadSha256: Sha256Schema,
}).strict();
export type RockdevDetectorFeatureBatch = z.infer<typeof RockdevDetectorFeatureBatchSchema>;

export const RockdevDetectorJobStateSchema = z.enum([
  "QUEUED",
  "STARTED",
  "SOURCE_VERIFIED",
  "CANDIDATES_GENERATED",
  "RUN_IMPORTED",
  "FEATURES_IMPORTED",
  "SUCCEEDED",
  "FAILED",
]);
export const RockdevDetectorJobEventSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal(ROCKDEV_DETECTOR_JOB_EVENT_CONTRACT),
  eventId: UuidSchema,
  jobId: UuidSchema,
  jobSha256: Sha256Schema,
  state: RockdevDetectorJobStateSchema,
  occurredAt: IsoDateTimeSchema,
  detail: z.record(z.unknown()).default({}),
}).strict();
export type RockdevDetectorJobEvent = z.infer<typeof RockdevDetectorJobEventSchema>;

const HistoricalThresholdsSchema = z.object({
  heuristic: z.number().min(0).max(1),
  model: z.number().min(0).max(1),
  ensemble: z.number().min(0).max(1),
}).strict();

export const TerrainDetectorJobV1Schema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal("topomare.rockdev.terrain-detector-job.v1"),
  sourceFile: JsonFileNameSchema,
  modelFile: JsonFileNameSchema,
  labelsFile: JsonFileNameSchema,
  candidatesFile: JsonFileNameSchema,
}).strict();

export const TerrainDetectorJobV2Schema = z.object({
  schemaVersion: z.literal(2),
  contract: z.literal("topomare.rockdev.terrain-detector-job.v2"),
  sourceFile: JsonFileNameSchema,
  modelFile: JsonFileNameSchema,
  labelsFile: JsonFileNameSchema,
  analysisCogFile: CogFileNameSchema,
  aoiFile: GeoJsonFileNameSchema,
  generatedAt: IsoDateTimeSchema,
  mode: z.enum(["SHADOW", "AUTO_CREATE"]),
  thresholds: HistoricalThresholdsSchema,
  proposalThreshold: z.number().min(0).max(1).default(0.35),
  analysisResolutionMetres: z.number().min(1).max(8).default(2),
  minimumSeparationMetres: z.number().min(4).max(100).default(12),
  maximumCandidates: z.number().int().min(1).max(10_000).default(5_000),
}).strict();

const TerrainDetectorJobV3BaseSchema = z.object({
  schemaVersion: z.literal(3),
  contract: z.literal("topomare.rockdev.terrain-detector-job.v3"),
  jobId: UuidSchema,
  sourceReleaseId: UuidSchema,
  sourceFile: JsonFileNameSchema,
  analysisCogFile: CogFileNameSchema,
  aoiFile: GeoJsonFileNameSchema,
  generatedAt: IsoDateTimeSchema,
  scan: RockdevDetectorScanParametersSchema,
  thresholds: RockdevDetectorThresholdsSchema,
}).strict();

export const TerrainDetectorBootstrapJobV3Schema = TerrainDetectorJobV3BaseSchema.extend({
  detectorKind: z.literal("HEURISTIC_BOOTSTRAP"),
  mode: z.literal("SHADOW"),
}).strict();

export const TerrainDetectorCnnJobV3Schema = TerrainDetectorJobV3BaseSchema.extend({
  detectorKind: z.literal("COMPACT_CNN"),
  mode: z.enum(["SHADOW", "AUTO_CREATE"]),
  modelFile: JsonFileNameSchema,
  trainingReceiptFile: JsonFileNameSchema,
  snapshotSha256: Sha256Schema,
  dependsOnActivationId: UuidSchema.optional(),
}).strict();

export const TerrainDetectorJobV3Schema = z.discriminatedUnion("detectorKind", [
  TerrainDetectorBootstrapJobV3Schema,
  TerrainDetectorCnnJobV3Schema,
]).superRefine((job, context) => {
  if (job.detectorKind === "COMPACT_CNN" && job.mode === "AUTO_CREATE" &&
      !job.dependsOnActivationId) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["dependsOnActivationId"],
      message: "automatic jobs must bind the eligible shadow activation",
    });
  }
});
export const TerrainDetectorJobSchema = z.union([
  TerrainDetectorJobV1Schema,
  TerrainDetectorJobV2Schema,
  TerrainDetectorJobV3Schema,
]);
export type TerrainDetectorJobV3 = z.infer<typeof TerrainDetectorJobV3Schema>;
export type TerrainDetectorJob = z.infer<typeof TerrainDetectorJobSchema>;

export const RockdevDetectorPublishedJobSchema = z.object({
  jobSha256: Sha256Schema,
  job: TerrainDetectorCnnJobV3Schema,
}).strict().superRefine((publication, context) => {
  if (publication.job.mode !== "AUTO_CREATE" || !publication.job.dependsOnActivationId) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["job", "mode"],
      message: "published jobs must be activation-bound automatic CNN jobs",
    });
  }
});
export type RockdevDetectorPublishedJob = z.infer<
  typeof RockdevDetectorPublishedJobSchema
>;

const CompactCnnFilterSchema = z.object({
  bias: z.number().finite(),
  kernels: z.object({
    slope: z.array(z.number().finite()).length(9),
    roughness: z.array(z.number().finite()).length(9),
    localRelief: z.array(z.number().finite()).length(9),
    curvature: z.array(z.number().finite()).length(9),
  }).strict(),
}).strict();

export const RockdevCompactCnnModelSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal("topomare.rockdev.terrain-cnn.v1"),
  modelVersion: NonEmptyIdentifierSchema,
  inputSize: z.literal(16),
  channelOrder: z.tuple([
    z.literal("slope"),
    z.literal("roughness"),
    z.literal("localRelief"),
    z.literal("curvature"),
  ]),
  filters: z.array(CompactCnnFilterSchema).length(8),
  denseWeights: z.array(z.number().finite()).length(8),
  denseBias: z.number().finite(),
}).strict();
export type RockdevCompactCnnModel = z.infer<typeof RockdevCompactCnnModelSchema>;

export function rockdevTerrainHeuristic(channels: RockdevTerrainChannels): {
  score: number;
  reasonCodes: string[];
} {
  const mean = (values: number[], absolute = false) => values.reduce(
    (sum, value) => sum + (absolute ? Math.abs(value) : value),
    0,
  ) / values.length;
  const slope = Math.max(0, mean(channels.slope));
  const roughness = Math.max(0, mean(channels.roughness));
  const localRelief = Math.max(0, mean(channels.localRelief));
  const curvature = mean(channels.curvature, true);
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

export function rockdevCompactCnnProbability(
  modelInput: RockdevCompactCnnModel,
  channelsInput: RockdevTerrainChannels,
): number {
  const model = RockdevCompactCnnModelSchema.parse(modelInput);
  const channels = RockdevTerrainChannelsSchema.parse(channelsInput);
  const activations = model.filters.map((filter) => {
    let total = 0;
    let positions = 0;
    for (let y = 1; y < 15; y += 1) {
      for (let x = 1; x < 15; x += 1) {
        let value = filter.bias;
        for (const channel of model.channelOrder) {
          const values = channels[channel];
          const kernel = filter.kernels[channel];
          for (let kernelY = -1; kernelY <= 1; kernelY += 1) {
            for (let kernelX = -1; kernelX <= 1; kernelX += 1) {
              value += values[(y + kernelY) * 16 + x + kernelX]! *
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

export function rockdevDetectorScores(
  model: RockdevCompactCnnModel,
  channels: RockdevTerrainChannels,
): { heuristicScore: number; modelScore: number; ensembleScore: number; reasonCodes: string[] } {
  const heuristic = rockdevTerrainHeuristic(channels);
  const modelScore = rockdevCompactCnnProbability(model, channels);
  return {
    heuristicScore: heuristic.score,
    modelScore,
    ensembleScore: heuristic.score * 0.45 + modelScore * 0.55,
    reasonCodes: [...heuristic.reasonCodes, "compact-cnn"],
  };
}

export const RockdevDetectorEvidenceIntentRequestSchema = z.object({
  mutationId: UuidSchema,
  fileName: z.string().trim().min(1).max(255),
  sha256: Sha256Schema,
  byteSize: z.number().int().min(1).max(33_554_432),
  mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]),
  width: z.number().int().min(1).max(20_000),
  height: z.number().int().min(1).max(20_000),
  capturedAt: IsoDateTimeSchema,
}).strict();
export type RockdevDetectorEvidenceIntentRequest = z.infer<
  typeof RockdevDetectorEvidenceIntentRequestSchema
>;

export const RockdevDetectorEvidenceIntentResponseSchema = z.object({
  evidenceUploadId: UuidSchema,
  stagedObjectKey: z.string().min(1).max(1_000),
  uploadUrl: z.string().url(),
  uploadMethod: z.literal("PUT"),
  requiredHeaders: z.record(z.string()),
  expiresAt: IsoDateTimeSchema,
  replayed: z.boolean(),
}).strict();
export type RockdevDetectorEvidenceIntentResponse = z.infer<
  typeof RockdevDetectorEvidenceIntentResponseSchema
>;

export const RockdevDetectorEvidenceCompletionRequestSchema = z.object({}).strict();
export const RockdevDetectorEvidenceCompletionResponseSchema = z.object({
  evidenceUploadId: UuidSchema,
  evidenceId: UuidSchema,
  blobSha256: Sha256Schema,
  completedAt: IsoDateTimeSchema,
  replayed: z.boolean(),
}).strict();
export type RockdevDetectorEvidenceCompletionResponse = z.infer<
  typeof RockdevDetectorEvidenceCompletionResponseSchema
>;

export const RockdevDetectorGpsObservationSchema = z.object({
  location: GeoJsonPointSchema,
  accuracyMetres: z.number().finite().min(0).max(30),
  observedAt: IsoDateTimeSchema,
}).strict();

const DetectorReviewV2BaseSchema = z.object({
  schemaVersion: z.literal(2),
  candidateId: UuidSchema,
  visibleExperimentId: UuidSchema.optional(),
}).strict();
export const RockdevDetectorCandidateReviewV2RequestSchema = z.discriminatedUnion("label", [
  DetectorReviewV2BaseSchema.extend({ label: z.literal("UNSURE") }).strict(),
  DetectorReviewV2BaseSchema.extend({
    label: z.literal("POSITIVE"),
    evidenceId: UuidSchema,
    observation: RockdevDetectorGpsObservationSchema,
    potential: z.number().int().min(1).max(3),
    note: z.string().trim().max(2_000).optional(),
  }).strict(),
  DetectorReviewV2BaseSchema.extend({
    label: z.literal("NEGATIVE"),
    evidenceId: UuidSchema,
    observation: RockdevDetectorGpsObservationSchema,
    note: z.string().trim().min(1).max(2_000),
  }).strict(),
]);
export type RockdevDetectorCandidateReviewV2Request = z.infer<
  typeof RockdevDetectorCandidateReviewV2RequestSchema
>;

export const RockdevDetectorCandidateReviewV2ResponseSchema = z.object({
  candidateId: UuidSchema,
  actorUserId: UuidSchema,
  label: z.enum(["POSITIVE", "NEGATIVE", "UNSURE"]),
  resolved: z.boolean(),
  siteId: UuidSchema.optional(),
  placeId: UuidSchema.optional(),
  boulderId: UuidSchema.optional(),
  reviewedAt: IsoDateTimeSchema,
  replayed: z.boolean(),
}).strict();
export type RockdevDetectorCandidateReviewV2Response = z.infer<
  typeof RockdevDetectorCandidateReviewV2ResponseSchema
>;

export const RockdevDetectorCandidateStatusSchema = z.enum([
  "UNREVIEWED",
  "CONFIRMED",
  "NEGATIVE",
  "MODEL_PREDICTED",
  "CLIFF_CONTEXT",
  "TALUS_CONTEXT",
]);
export type RockdevDetectorCandidateStatus = z.infer<
  typeof RockdevDetectorCandidateStatusSchema
>;

export const RockdevDetectorCandidateMapItemSchema = z.object({
  candidateId: UuidSchema,
  runId: UuidSchema,
  detectorKind: RockdevDetectorMapKindSchema,
  location: GeoJsonPointSchema,
  footprint: RockdevGeoJsonPolygonSchema,
  candidateKind: RockdevDetectorMapCandidateKindSchema,
  status: RockdevDetectorCandidateStatusSchema,
  heuristicScore: z.number().min(0).max(1),
  modelScore: z.number().min(0).max(1).optional(),
  ensembleScore: z.number().min(0).max(1),
  reasonCodes: z.array(z.string()).max(32),
  featureComplete: z.boolean(),
  generatedAt: IsoDateTimeSchema,
  profileId: UuidSchema.optional(),
  profileDigest: Sha256Schema.optional(),
  nationalSource: z.object({sourceId: NonEmptyIdentifierSchema, sourceVersion: NonEmptyIdentifierSchema,
    spatialBlock: z.string().max(120), algorithm:z.literal("CLIFF_TOE_APRON_GRID_V2")}).strict().optional(),
  componentScores: z.record(z.string(), z.number().min(0).max(1)).optional(),
  sourceCliff: z.object({
    componentId: NonEmptyIdentifierSchema,
    areaSquareMetres: z.number().positive(),
    maximumSlopeDegrees: z.number().min(0).max(90),
    maximumAbsoluteCurvaturePerMetre: z.number().nonnegative(),
    seedLocation: GeoJsonPointSchema,
    cellsSha256: Sha256Schema,
  }).strict().optional(),
  descent: z.object({
    lengthMetres: z.number().nonnegative().max(500),
    verticalDropMetres: z.number().nonnegative().max(10_000),
    stepCount: z.number().int().positive().max(10_000),
    traceSha256: Sha256Schema,
  }).strict().optional(),
  landing: z.object({
    firstQualifyingStep: z.number().int().positive().max(10_000),
    meanSlopeDegrees: z.number().min(0).max(90),
    roughnessMetres: z.number().nonnegative(),
    localReliefMetres: z.number().nonnegative(),
    qualifyingFraction: z.number().min(0).max(1),
    patchCellsSha256: Sha256Schema,
  }).strict().optional(),
  nearestWay: z.object({
    wayId: z.string().regex(/^[1-9][0-9]{0,18}$/u),
    highwayClass: z.string().regex(/^[a-z_]{1,40}$/u),
    access: z.enum(["ALLOWED", "DESIGNATED", "PERMISSIVE", "UNKNOWN", "PRIVATE", "PROHIBITED"]),
    distanceMetres: z.number().nonnegative().max(50_000),
  }).strict().nullable().optional(),
  experimentalGeology: z.object({
    experimentId: UuidSchema,
    baselineScore: z.number().min(0).max(1),
    score: z.number().min(0).max(1),
    lithology: z.string().trim().min(1).max(240).nullable(),
    geologicalSystem: z.string().trim().min(1).max(120).nullable(),
    contactDistanceBand: z.enum(["ON", "LT_25M", "LT_100M", "LT_500M", "GE_500M", "MISSING"]),
    faultDistanceBand: z.enum(["ON", "LT_25M", "LT_100M", "LT_500M", "GE_500M", "MISSING"]),
    ambiguous: z.boolean(),
    missing: z.boolean(),
    label: z.literal("Experimental · 1:1,000,000 · not used for place creation."),
  }).strict().optional(),
}).strict();
export type RockdevDetectorCandidateMapItem = z.infer<
  typeof RockdevDetectorCandidateMapItemSchema
>;

export const RockdevDetectorCandidatesResponseSchema = z.object({
  candidates: z.array(RockdevDetectorCandidateMapItemSchema).max(5_000),
  nextCursor: z.string().max(256).optional(),
}).strict();
export type RockdevDetectorCandidatesResponse = z.infer<
  typeof RockdevDetectorCandidatesResponseSchema
>;

export const RockdevDetectorOperationalStateSchema = z.enum([
  "UNSEEDED",
  "AWAITING_SOURCE_APPROVAL",
  "SCANNING",
  "FIELD_REVIEW",
  "TRAINING_READY",
  "MODEL_VALIDATING",
  "ACTIVE",
  "FAILED",
]);
export const RockdevDetectorStatusResponseSchema = z.object({
  state: RockdevDetectorOperationalStateSchema,
  sourceReleaseId: UuidSchema.optional(),
  bootstrapRunId: UuidSchema.optional(),
  activeModelVersion: NonEmptyIdentifierSchema.optional(),
  counts: z.object({
    candidates: z.number().int().nonnegative(),
    featureComplete: z.number().int().nonnegative(),
    resolved: z.number().int().nonnegative(),
    positive: z.number().int().nonnegative(),
    negative: z.number().int().nonnegative(),
  }).strict(),
  trainingGate: z.object({
    requiredResolved: z.literal(300),
    requiredPositive: z.literal(60),
    requiredNegative: z.literal(60),
    nextSnapshotAt: z.number().int().min(300),
    ready: z.boolean(),
  }).strict(),
  activationGate: z.object({
    requiredPredictedPositives: z.literal(100),
    requiredPrecision: z.literal(0.75),
    predictedPositives: z.number().int().nonnegative(),
    precision: z.number().min(0).max(1),
    ready: z.boolean(),
  }).strict(),
  failure: z.object({ code: z.string().max(128), occurredAt: IsoDateTimeSchema }).optional(),
}).strict();
export type RockdevDetectorStatusResponse = z.infer<
  typeof RockdevDetectorStatusResponseSchema
>;

const RolloutRunEvidenceSchema = z.object({
  runId: UuidSchema,
  jobId: UuidSchema,
  jobSha256: Sha256Schema,
  succeeded: z.boolean(),
}).strict();

export const RockdevDetectorRolloutEvidenceSchema = z.object({
  sourceReleaseId: UuidSchema,
  sourceRegistered: z.boolean(),
  sourceArtifactsExact: z.boolean(),
  sourceApproved: z.boolean(),
  bootstrap: RolloutRunEvidenceSchema.extend({
    candidateCount: z.number().int().nonnegative(),
    boulderCandidateCount: z.number().int().nonnegative(),
    featureCount: z.number().int().nonnegative(),
    featureComplete: z.boolean(),
  }).strict().optional(),
  active: z.object({
    modelVersion: NonEmptyIdentifierSchema,
    trainingReceiptPresent: z.boolean(),
    shadowEligible: z.boolean(),
    shadow: RolloutRunEvidenceSchema,
    automatic: RolloutRunEvidenceSchema,
  }).strict().optional(),
}).strict();
export type RockdevDetectorRolloutEvidence = z.infer<
  typeof RockdevDetectorRolloutEvidenceSchema
>;

export const RockdevDetectorCorrectionRequestSchema = z.object({
  candidateId: UuidSchema,
  correctedLabel: z.enum(["POSITIVE", "NEGATIVE"]),
  reason: z.string().trim().min(1).max(2_000),
}).strict();
export const RockdevDetectorCorrectionResponseSchema = z.object({
  correctionId: UuidSchema,
  candidateId: UuidSchema,
  previousLabel: z.enum(["POSITIVE", "NEGATIVE"]),
  correctedLabel: z.enum(["POSITIVE", "NEGATIVE"]),
  staleModelVersions: z.array(NonEmptyIdentifierSchema).max(10_000),
  correctedAt: IsoDateTimeSchema,
  replayed: z.boolean(),
}).strict();
export type RockdevDetectorCorrectionRequest = z.infer<
  typeof RockdevDetectorCorrectionRequestSchema
>;
export type RockdevDetectorCorrectionResponse = z.infer<
  typeof RockdevDetectorCorrectionResponseSchema
>;

export const RockdevDetectorTrainingSnapshotPageSchema = z.object({
  snapshotId: UuidSchema,
  snapshotSha256: Sha256Schema,
  sequence: z.number().int().positive(),
  cutoffAt: IsoDateTimeSchema,
  labelCount: z.number().int().min(300),
  positiveCount: z.number().int().min(60),
  negativeCount: z.number().int().min(60),
  sourceReleaseIds: z.array(UuidSchema).min(1).max(1_000),
  items: z.array(z.object({
    ordinal: z.number().int().nonnegative(),
    candidateId: UuidSchema,
    truth: z.boolean(),
    spatialBlock: z.string().regex(/^-?[0-9]+:-?[0-9]+$/u),
    partition: z.enum(["TRAIN", "HOLDOUT"]),
    featureSha256: Sha256Schema,
    channels: RockdevTerrainChannelsSchema,
  }).strict()).max(100),
  nextCursor: z.number().int().nonnegative().optional(),
}).strict();
export type RockdevDetectorTrainingSnapshotPage = z.infer<
  typeof RockdevDetectorTrainingSnapshotPageSchema
>;

const DetectorSpatialBlockSchema = z.string().regex(/^-?[0-9]+:-?[0-9]+$/u);

export const RockdevDetectorTrainingReceiptSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal(ROCKDEV_DETECTOR_TRAINING_RECEIPT_CONTRACT),
  modelVersion: NonEmptyIdentifierSchema,
  sourceReleaseIds: z.array(UuidSchema).min(1).max(1_000),
  snapshotId: UuidSchema,
  snapshotSha256: Sha256Schema,
  split: z.object({
    algorithm: z.literal("sha256-block-mod3-v1"),
    blockSizeMetres: z.literal(2_000),
    trainingBlocks: z.array(DetectorSpatialBlockSchema).min(1).max(100_000),
    holdoutBlocks: z.array(DetectorSpatialBlockSchema).min(1).max(100_000),
  }).strict(),
  code: z.object({ treeSha256: Sha256Schema, trainerSha256: Sha256Schema }).strict(),
  trainerImageDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  hyperparameters: z.object({
    filters: z.literal(8),
    kernelSize: z.literal(3),
    epochs: z.literal(200),
    batchSize: z.literal(32),
    learningRate: z.literal(0.001),
    l2: z.literal(0.0001),
    loss: z.literal("class-balanced-binary-cross-entropy"),
    optimizer: z.literal("adam"),
  }).strict(),
  thresholds: RockdevDetectorThresholdsSchema,
  holdout: z.object({
    truePositive: z.number().int().nonnegative(),
    falsePositive: z.number().int().nonnegative(),
    trueNegative: z.number().int().nonnegative(),
    falseNegative: z.number().int().nonnegative(),
    predictedPositives: z.number().int().nonnegative(),
    precision: z.number().min(0).max(1),
  }).strict(),
  seed: z.number().int().nonnegative().max(0xffff_ffff),
  modelSha256: Sha256Schema,
  trainedAt: IsoDateTimeSchema,
}).strict().superRefine((receipt, context) => {
  const predictedPositives = receipt.holdout.truePositive + receipt.holdout.falsePositive;
  const precision = predictedPositives === 0
    ? 0
    : receipt.holdout.truePositive / predictedPositives;
  if (receipt.holdout.predictedPositives !== predictedPositives ||
      Math.abs(receipt.holdout.precision - precision) > 1e-12) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["holdout"],
      message: "holdout confusion counts, predicted positives, and precision differ",
    });
  }
  if (receipt.seed !== Number.parseInt(receipt.snapshotSha256.slice(0, 8), 16)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["seed"],
      message: "trainer seed must be derived from the snapshot SHA-256",
    });
  }
  const trainingBlocks = new Set(receipt.split.trainingBlocks);
  const holdoutBlocks = new Set(receipt.split.holdoutBlocks);
  if (trainingBlocks.size !== receipt.split.trainingBlocks.length ||
      holdoutBlocks.size !== receipt.split.holdoutBlocks.length ||
      [...trainingBlocks].some((block) => holdoutBlocks.has(block))) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["split"],
      message: "training and holdout spatial blocks must be unique and disjoint",
    });
  }
});
export type RockdevDetectorTrainingReceipt = z.infer<
  typeof RockdevDetectorTrainingReceiptSchema
>;

export const RockdevDetectorModelPublicationSchema = z.object({
  model: RockdevCompactCnnModelSchema,
  receipt: RockdevDetectorTrainingReceiptSchema,
  receiptSha256: Sha256Schema,
}).strict().superRefine((publication, context) => {
  if (publication.model.modelVersion !== publication.receipt.modelVersion) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["model"], message: "model and receipt versions differ" });
  }
});
export type RockdevDetectorModelPublication = z.infer<
  typeof RockdevDetectorModelPublicationSchema
>;
