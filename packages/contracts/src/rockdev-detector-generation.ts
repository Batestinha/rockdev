import { z } from "zod";
import {
  GeoJsonPointSchema,
  IsoDateTimeSchema,
  NonEmptyIdentifierSchema,
  Sha256Schema,
  UuidSchema,
} from "./common.js";
import { RockdevGeoJsonPolygonSchema } from "./rockdev-map.js";
import { RockdevTerrainChannelsSchema } from "./rockdev-detector.js";
import { RockdevActorSchema } from "./rockdev-actor.js";

export const ROCKDEV_DETECTOR_GENERATION_PROFILE_CONTRACT =
  "topomare.rockdev.detector-generation-profile.v2" as const;
export const ROCKDEV_DETECTOR_SOURCE_V2_CONTRACT =
  "topomare.rockdev.detector-source.v2" as const;
export const ROCKDEV_TERRAIN_DETECTOR_JOB_V4_CONTRACT =
  "topomare.rockdev.terrain-detector-job.v4" as const;
export const ROCKDEV_DETECTOR_RUN_V4_CONTRACT =
  "topomare.rockdev.detector-run.v4" as const;
export const ROCKDEV_DETECTOR_TRAINING_SNAPSHOT_V2_CONTRACT =
  "topomare.rockdev.detector-training-snapshot.v2" as const;
export const ROCKDEV_LNEG_CONTEXT_RELEASE_CONTRACT =
  "topomare.rockdev.lneg-detector-context.v1" as const;
export const ROCKDEV_LNEG_SHADOW_EXPERIMENT_CONTRACT =
  "topomare.rockdev.lneg-shadow-experiment.v1" as const;

const BoundedReasonSchema = z.string().trim().min(1).max(2_000);
const RevisionSchema = z.number().int().positive().safe();

export const RockdevDetectorScoreWeightsSchema = z.object({
  sourceSlope: z.number().int().min(0).max(100),
  sourceCurvature: z.number().int().min(0).max(100),
  verticalDrop: z.number().int().min(0).max(100),
  landingGentleness: z.number().int().min(0).max(100),
  landingRoughness: z.number().int().min(0).max(100),
  landingRelief: z.number().int().min(0).max(100),
  access: z.number().int().min(0).max(100),
}).strict().refine(
  (weights) => Object.values(weights).reduce((sum, value) => sum + value, 0) === 100,
  "detector score weights must sum exactly to 100",
);

export const RockdevCliffToeApronConfigurationSchema = z.object({
  algorithm: z.literal("CLIFF_TOE_APRON_V1"),
  analysisResolutionMetres: z.number().min(1).max(8),
  minimumCandidateSeparationMetres: z.number().min(4).max(100),
  maximumCandidates: z.number().int().min(1).max(10_000),
  sourceFace: z.object({
    minimumSlopeDegrees: z.number().min(15).max(75),
    minimumAbsoluteCurvaturePerMetre: z.number().min(0).max(5),
    minimumConnectedAreaSquareMetres: z.number().min(4).max(10_000),
    seedSpacingMetres: z.number().min(4).max(100),
    slopeSaturationDegrees: z.number().min(15).max(90),
    curvatureSaturationPerMetre: z.number().min(0.01).max(10),
  }).strict(),
  descent: z.object({
    minimumTraceMetres: z.number().min(0).max(500),
    maximumTraceMetres: z.number().min(0).max(500),
    minimumVerticalDropMetres: z.number().min(0).max(100),
    corridorHalfWidthMetres: z.number().min(2).max(50),
    dropSaturationMetres: z.number().min(0.01).max(200),
  }).strict(),
  landing: z.object({
    maximumMeanSlopeDegrees: z.number().min(0).max(45),
    minimumRoughnessMetres: z.number().min(0).max(5),
    minimumLocalReliefMetres: z.number().min(0).max(20),
    patchRadiusMetres: z.number().min(2).max(32),
    minimumQualifyingFraction: z.number().min(0.1).max(1),
    slopeSaturationDegrees: z.number().min(0).max(45),
    roughnessSaturationMetres: z.number().min(0.01).max(10),
    reliefSaturationMetres: z.number().min(0.01).max(40),
  }).strict(),
  access: z.object({
    fullScoreThroughMetres: z.number().min(0).max(20_000),
    zeroScoreAtMetres: z.number().min(0).max(20_000),
    hardMaximumMetres: z.number().min(0).max(50_000).nullable(),
  }).strict(),
  weights: RockdevDetectorScoreWeightsSchema,
  acceptanceScore: z.number().min(0).max(1),
  reasonThresholds: z.object({
    strongSourceFace: z.number().min(0).max(1),
    strongLanding: z.number().min(0).max(1),
    accessible: z.number().min(0).max(1),
  }).strict(),
}).strict().superRefine((configuration, context) => {
  if (configuration.descent.maximumTraceMetres <= configuration.descent.minimumTraceMetres) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["descent", "maximumTraceMetres"],
      message: "maximum trace distance must exceed minimum trace distance",
    });
  }
  if (configuration.access.zeroScoreAtMetres <= configuration.access.fullScoreThroughMetres) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["access", "zeroScoreAtMetres"],
      message: "access breakpoints must be strictly ordered",
    });
  }
  if (configuration.access.hardMaximumMetres !== null &&
      configuration.access.hardMaximumMetres <= configuration.access.zeroScoreAtMetres) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["access", "hardMaximumMetres"],
      message: "optional hard maximum must exceed the zero-score distance",
    });
  }
});
export type RockdevCliffToeApronConfiguration = z.infer<
  typeof RockdevCliffToeApronConfigurationSchema
>;

export const CLIFF_TOE_APRON_V1_DEFAULT_CONFIGURATION: RockdevCliffToeApronConfiguration = {
  algorithm: "CLIFF_TOE_APRON_V1",
  analysisResolutionMetres: 2,
  minimumCandidateSeparationMetres: 12,
  maximumCandidates: 5_000,
  sourceFace: {
    minimumSlopeDegrees: 33,
    minimumAbsoluteCurvaturePerMetre: 0.4,
    minimumConnectedAreaSquareMetres: 16,
    seedSpacingMetres: 16,
    slopeSaturationDegrees: 60,
    curvatureSaturationPerMetre: 2,
  },
  descent: {
    minimumTraceMetres: 8,
    maximumTraceMetres: 180,
    minimumVerticalDropMetres: 4,
    corridorHalfWidthMetres: 8,
    dropSaturationMetres: 30,
  },
  landing: {
    maximumMeanSlopeDegrees: 18,
    minimumRoughnessMetres: 0.3,
    minimumLocalReliefMetres: 0.7,
    patchRadiusMetres: 8,
    minimumQualifyingFraction: 0.5,
    slopeSaturationDegrees: 0,
    roughnessSaturationMetres: 1.5,
    reliefSaturationMetres: 2,
  },
  access: {
    fullScoreThroughMetres: 25,
    zeroScoreAtMetres: 1_000,
    hardMaximumMetres: null,
  },
  weights: {
    sourceSlope: 10,
    sourceCurvature: 10,
    verticalDrop: 15,
    landingGentleness: 15,
    landingRoughness: 20,
    landingRelief: 20,
    access: 10,
  },
  acceptanceScore: 0.35,
  reasonThresholds: {
    strongSourceFace: 0.7,
    strongLanding: 0.7,
    accessible: 0.5,
  },
};

export const RockdevDetectorGenerationProfileSchema = z.object({
  schemaVersion: z.literal(2),
  contract: z.literal(ROCKDEV_DETECTOR_GENERATION_PROFILE_CONTRACT),
  profileId: UuidSchema,
  name: z.string().trim().min(1).max(120),
  baseProfileId: UuidSchema.nullable(),
  areaPlaceId: UuidSchema,
  areaGeometryRevision: RevisionSchema,
  sourceReleaseId: UuidSchema,
  sourceManifestSha256: Sha256Schema,
  configuration: RockdevCliffToeApronConfigurationSchema,
  configurationSha256: Sha256Schema,
  changeReason: BoundedReasonSchema,
  createdBy: RockdevActorSchema,
  createdAt: IsoDateTimeSchema,
}).strict();
export type RockdevDetectorGenerationProfile = z.infer<
  typeof RockdevDetectorGenerationProfileSchema
>;

export const RockdevDetectorGenerationProfileCreateRequestSchema = z.object({
  mutationId: UuidSchema,
  baseProfileId: UuidSchema.nullable(),
  areaPlaceId: UuidSchema,
  areaGeometryRevision: RevisionSchema,
  sourceReleaseId: UuidSchema,
  name: z.string().trim().min(1).max(120),
  changeReason: BoundedReasonSchema,
  configuration: RockdevCliffToeApronConfigurationSchema,
}).strict();
export type RockdevDetectorGenerationProfileCreateRequest = z.infer<
  typeof RockdevDetectorGenerationProfileCreateRequestSchema
>;

export const RockdevDetectorGenerationProfileCreateResponseSchema = z.object({
  profile: RockdevDetectorGenerationProfileSchema,
  replayed: z.boolean(),
}).strict();
export type RockdevDetectorGenerationProfileCreateResponse = z.infer<
  typeof RockdevDetectorGenerationProfileCreateResponseSchema
>;

export const RockdevDetectorGenerationProfileListResponseSchema = z.object({
  profiles: z.array(RockdevDetectorGenerationProfileSchema).max(1_000),
  activeProfileId: UuidSchema.nullable(),
  activationRevision: z.number().int().nonnegative().safe(),
}).strict();
export type RockdevDetectorGenerationProfileListResponse = z.infer<
  typeof RockdevDetectorGenerationProfileListResponseSchema
>;

export const RockdevDetectorGenerationActivationRequestSchema = z.object({
  mutationId: UuidSchema,
  expectedActivationRevision: z.number().int().nonnegative().safe(),
  reason: BoundedReasonSchema,
  acknowledgeNoShadowComparison: z.boolean().default(false),
}).strict();
export type RockdevDetectorGenerationActivationRequest = z.infer<
  typeof RockdevDetectorGenerationActivationRequestSchema
>;

export const RockdevDetectorGenerationActivationSchema = z.object({
  activationId: UuidSchema,
  profileId: UuidSchema,
  profileDigest: Sha256Schema,
  previousProfileId: UuidSchema.nullable(),
  activationRevision: RevisionSchema,
  shadowComparisonId: UuidSchema.nullable(),
  reason: BoundedReasonSchema,
  activatedBy: RockdevActorSchema,
  activatedAt: IsoDateTimeSchema,
  replayed: z.boolean(),
}).strict();
export type RockdevDetectorGenerationActivation = z.infer<
  typeof RockdevDetectorGenerationActivationSchema
>;

export const RockdevDetectorShadowRunRequestSchema = z.object({
  mutationId: UuidSchema,
  reason: BoundedReasonSchema,
}).strict();
export type RockdevDetectorShadowRunRequest = z.infer<
  typeof RockdevDetectorShadowRunRequestSchema
>;

export const RockdevDetectorRunCreateRequestSchema = z.object({
  mutationId: UuidSchema,
  areaPlaceId: UuidSchema,
  mode: z.enum(["SHADOW", "AUTO_CREATE"]),
  profileId: UuidSchema.optional(),
}).strict();
export type RockdevDetectorRunCreateRequest = z.infer<
  typeof RockdevDetectorRunCreateRequestSchema
>;

export const RockdevDetectorAutoCreationRequestSchema = z.object({
  mutationId: UuidSchema,
  reason: BoundedReasonSchema,
}).strict();
export type RockdevDetectorAutoCreationRequest = z.infer<typeof RockdevDetectorAutoCreationRequestSchema>;
export const RockdevDetectorAutoCreationBatchSchema = z.object({
  batchId: UuidSchema,
  runId: UuidSchema,
  actor: RockdevActorSchema,
  createdSectorIds: z.array(UuidSchema).max(100),
  suppressedCount: z.number().int().nonnegative().max(10_000),
  remainingCount: z.number().int().nonnegative().max(10_000),
  replayed: z.boolean(),
}).strict();
export type RockdevDetectorAutoCreationBatch = z.infer<typeof RockdevDetectorAutoCreationBatchSchema>;

export const RockdevDetectorGenerationJobStateSchema = z.enum([
  "QUEUED",
  "RUNNING",
  "COMPLETED",
  "FAILED",
  "CANCELLED",
]);

export const RockdevDetectorGenerationJobResponseSchema = z.object({
  jobId: UuidSchema,
  mode: z.enum(["SHADOW", "AUTO_CREATE"]),
  state: RockdevDetectorGenerationJobStateSchema,
  jobSha256: Sha256Schema,
  job: z.lazy(() => RockdevTerrainDetectorJobV4Schema),
  queuedBy: RockdevActorSchema,
  replayed: z.boolean(),
}).strict();
export type RockdevDetectorGenerationJobResponse = z.infer<
  typeof RockdevDetectorGenerationJobResponseSchema
>;

export const RockdevDetectorGenerationJobEventSchema = z.object({
  eventId: UuidSchema,
  jobId: UuidSchema,
  state: RockdevDetectorGenerationJobStateSchema,
  occurredAt: IsoDateTimeSchema,
  detail: z.record(
    z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,127}$/u),
    z.union([z.string().max(2_000), z.number(), z.boolean(), z.null()]),
  ).default({}),
}).strict();
export type RockdevDetectorGenerationJobEvent = z.infer<
  typeof RockdevDetectorGenerationJobEventSchema
>;

const RockdevDetectorComponentDistributionSchema = z.object({
  minimum: z.number(),
  maximum: z.number(),
  mean: z.number(),
}).strict();

export const RockdevDetectorShadowComparisonSchema = z.object({
  comparisonId: UuidSchema,
  profileId: UuidSchema,
  activeProfileId: UuidSchema.nullable(),
  candidateCount: z.number().int().nonnegative().max(10_000),
  activeCandidateCount: z.number().int().nonnegative().max(10_000),
  overlapCount: z.number().int().nonnegative().max(10_000),
  componentDistributions: z.object({
    sourceSlope: RockdevDetectorComponentDistributionSchema,
    sourceCurvature: RockdevDetectorComponentDistributionSchema,
    verticalDrop: RockdevDetectorComponentDistributionSchema,
    landingGentleness: RockdevDetectorComponentDistributionSchema,
    landingRoughness: RockdevDetectorComponentDistributionSchema,
    landingRelief: RockdevDetectorComponentDistributionSchema,
    access: RockdevDetectorComponentDistributionSchema,
  }).strict(),
  manualPositiveCoverage: z.number().min(0).max(1),
  holdout: z.object({
    precision: z.number().min(0).max(1),
    recall: z.number().min(0).max(1),
    sampleSize: z.number().int().nonnegative(),
  }).strict(),
  addedCandidateIds: z.array(UuidSchema).max(10_000),
  removedCandidateIds: z.array(UuidSchema).max(10_000),
  createdAt: IsoDateTimeSchema,
}).strict();
export type RockdevDetectorShadowComparison = z.infer<
  typeof RockdevDetectorShadowComparisonSchema
>;

export const RockdevDetectorSourceArtifactKindV2Schema = z.enum([
  "SOURCE_MANIFEST",
  "LIDAR_COG",
  "LAND_AOI",
  "ACCESS_WAYS",
]);

export const RockdevDetectorSourceV2Schema = z.object({
  schemaVersion: z.literal(2),
  contract: z.literal(ROCKDEV_DETECTOR_SOURCE_V2_CONTRACT),
  sourceReleaseId: UuidSchema,
  areaPlaceId: UuidSchema,
  areaGeometryRevision: RevisionSchema,
  sourceManifestSha256: Sha256Schema,
  artifacts: z.array(z.object({
    kind: RockdevDetectorSourceArtifactKindV2Schema,
    fileName: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/u),
    sha256: Sha256Schema,
    byteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  }).strict()).length(4),
  approvedAt: IsoDateTimeSchema,
}).strict().superRefine((source, context) => {
  const kinds = new Set(source.artifacts.map((artifact) => artifact.kind));
  if (kinds.size !== 4) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["artifacts"],
      message: "detector source v2 requires exactly one artifact of every kind",
    });
  }
  const manifest = source.artifacts.find((artifact) => artifact.kind === "SOURCE_MANIFEST");
  if (manifest && manifest.sha256 !== source.sourceManifestSha256) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["sourceManifestSha256"],
      message: "source manifest artifact digest must match the source binding",
    });
  }
});
export type RockdevDetectorSourceV2 = z.infer<typeof RockdevDetectorSourceV2Schema>;

export const RockdevDetectorSourceV2RegistrationRequestSchema = z.object({
  source: RockdevDetectorSourceV2Schema,
  accessEvidence: z.object({
    osmSnapshotAt: IsoDateTimeSchema,
    coordinateReferenceSystem: z.literal("EPSG:3763"),
    includedHighwayClasses: z.array(z.string().regex(/^[a-z_]{1,40}$/u)).min(1).max(64),
    excludedHighwayClasses: z.array(z.string().regex(/^[a-z_]{1,40}$/u)).min(5).max(64),
    wayCount: z.number().int().nonnegative().safe(),
  }).strict(),
}).strict().superRefine((request, context) => {
  const excluded = new Set(request.accessEvidence.excludedHighwayClasses);
  for (const required of ["motorway", "motorway_link", "construction", "proposed", "platform"]) {
    if (!excluded.has(required)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["accessEvidence", "excludedHighwayClasses"],
        message: `physical access artifact must exclude ${required}` });
    }
  }
});
export type RockdevDetectorSourceV2RegistrationRequest = z.infer<
  typeof RockdevDetectorSourceV2RegistrationRequestSchema
>;

export const RockdevDetectorSourceV2RegistrationResponseSchema = z.object({
  source: RockdevDetectorSourceV2Schema,
  replayed: z.boolean(),
}).strict();
export type RockdevDetectorSourceV2RegistrationResponse = z.infer<
  typeof RockdevDetectorSourceV2RegistrationResponseSchema
>;

const DetectorSourceWorkArtifactSchema = z.object({
  kind: RockdevDetectorSourceArtifactKindV2Schema,
  fileName: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/u),
  objectKey: z.string().regex(/^inputs\/[A-Za-z0-9][A-Za-z0-9._/-]{0,990}$/u)
    .refine((value) => !value.includes("..") && !value.includes("//"), "artifact object key must be normalized"),
  sha256: Sha256Schema,
  byteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
}).strict();

export const RockdevDetectorGenerationWorkSchema = z.object({
  publication: RockdevDetectorGenerationJobResponseSchema,
  profile: RockdevDetectorGenerationProfileSchema,
  artifacts: z.array(DetectorSourceWorkArtifactSchema).length(4),
}).strict().superRefine((work, context) => {
  if (work.publication.job.binding.profileId !== work.profile.profileId ||
      work.publication.job.binding.profileDigest !== work.profile.configurationSha256) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["profile"],
      message: "worker profile differs from the immutable job binding" });
  }
  const kinds = new Set(work.artifacts.map((artifact) => artifact.kind));
  if (kinds.size !== 4 || work.artifacts.some((artifact) =>
    work.publication.job.binding.sourceArtifactDigests[artifact.kind] !== artifact.sha256)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["artifacts"],
      message: "worker artifacts differ from the immutable job binding" });
  }
});
export type RockdevDetectorGenerationWork = z.infer<typeof RockdevDetectorGenerationWorkSchema>;

export const RockdevAccessClassificationSchema = z.enum([
  "ALLOWED",
  "DESIGNATED",
  "PERMISSIVE",
  "UNKNOWN",
  "PRIVATE",
  "PROHIBITED",
]);

export const RockdevNearestWayEvidenceSchema = z.object({
  wayId: z.string().regex(/^[1-9][0-9]{0,18}$/u).refine(
    (value) => BigInt(value) <= 9_223_372_036_854_775_807n,
    "OSM way ID must fit the retained signed-bigint boundary",
  ),
  // OSM can add physical highway values without a Rockdev release. Keep the
  // value strict and bounded, while the source builder excludes the reviewed
  // motorway and non-physical pseudo-highway set.
  highwayClass: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/u),
  access: RockdevAccessClassificationSchema,
  distanceMetres: z.number().nonnegative().max(50_000),
}).strict();

export const RockdevCliffToeCandidateEvidenceSchema = z.object({
  candidateId: UuidSchema,
  location: GeoJsonPointSchema,
  footprint: RockdevGeoJsonPolygonSchema,
  candidateKind: z.literal("CLIFF_TOE"),
  profileId: UuidSchema,
  profileDigest: Sha256Schema,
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
    componentId: NonEmptyIdentifierSchema,
    areaSquareMetres: z.number().positive(),
    maximumSlopeDegrees: z.number().min(0).max(90),
    maximumAbsoluteCurvaturePerMetre: z.number().nonnegative(),
    seedLocation: GeoJsonPointSchema,
    cellsSha256: Sha256Schema,
  }).strict(),
  descent: z.object({
    lengthMetres: z.number().nonnegative().max(500),
    verticalDropMetres: z.number().nonnegative().max(10_000),
    stepCount: z.number().int().positive().max(10_000),
    traceSha256: Sha256Schema,
  }).strict(),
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
  nms: z.object({
    rank: z.number().int().positive().max(10_000),
    evidenceSha256: Sha256Schema,
  }).strict(),
}).strict();
export type RockdevCliffToeCandidateEvidence = z.infer<
  typeof RockdevCliffToeCandidateEvidenceSchema
>;

const DetectorBindingV4Schema = z.object({
  areaPlaceId: UuidSchema,
  areaGeometryRevision: RevisionSchema,
  sourceReleaseId: UuidSchema,
  sourceArtifactDigests: z.record(RockdevDetectorSourceArtifactKindV2Schema, Sha256Schema),
  profileId: UuidSchema,
  profileDigest: Sha256Schema,
  algorithm: z.literal("CLIFF_TOE_APRON_V1"),
  modelVersion: NonEmptyIdentifierSchema.nullable(),
  modelSha256: Sha256Schema.nullable(),
}).strict().refine(
  (binding) => (binding.modelVersion === null) === (binding.modelSha256 === null),
  { path: ["modelSha256"], message: "model ID and digest must be bound together" },
);

export const RockdevTerrainDetectorJobV4Schema = z.object({
  schemaVersion: z.literal(4),
  contract: z.literal(ROCKDEV_TERRAIN_DETECTOR_JOB_V4_CONTRACT),
  jobId: UuidSchema,
  mode: z.enum(["SHADOW", "AUTO_CREATE"]),
  queuedAt: IsoDateTimeSchema,
  binding: DetectorBindingV4Schema,
}).strict();
export type RockdevTerrainDetectorJobV4 = z.infer<typeof RockdevTerrainDetectorJobV4Schema>;

export const RockdevDetectorRunV4Schema = z.object({
  schemaVersion: z.literal(4),
  contract: z.literal(ROCKDEV_DETECTOR_RUN_V4_CONTRACT),
  runId: UuidSchema,
  jobId: UuidSchema,
  mode: z.enum(["SHADOW", "AUTO_CREATE"]),
  binding: DetectorBindingV4Schema,
  candidates: z.array(RockdevCliffToeCandidateEvidenceSchema).max(10_000),
  generatedAt: IsoDateTimeSchema,
  candidatesSha256: Sha256Schema,
  receiptSha256: Sha256Schema,
}).strict().superRefine((run, context) => {
  const ids = new Set<string>();
  for (const [index, candidate] of run.candidates.entries()) {
    if (ids.has(candidate.candidateId)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["candidates", index, "candidateId"], message: "candidate IDs must be unique" });
    }
    ids.add(candidate.candidateId);
    if (candidate.profileId !== run.binding.profileId || candidate.profileDigest !== run.binding.profileDigest) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["candidates", index, "profileId"], message: "candidate profile binding differs from its run" });
    }
  }
  if (run.mode === "AUTO_CREATE" && (run.binding.modelVersion === null || run.binding.modelSha256 === null)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["binding", "modelVersion"], message: "automatic jobs require an eligible pinned compact-CNN model" });
  }
});
export type RockdevDetectorRunV4 = z.infer<typeof RockdevDetectorRunV4Schema>;

export const RockdevManualBoulderEligibilitySchema = z.enum([
  "INCLUDED",
  "UNLOCATED",
  "OUTSIDE_COVERAGE",
  "INVALID_ANCESTOR",
  "DETECTOR_ORIGIN_DEDUPLICATED",
]);

const ManualBoulderTrainingBaseSchema = z.object({
  placeId: UuidSchema,
  geometryRevision: RevisionSchema,
  sourceReleaseId: UuidSchema,
  extractorImageDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
}).strict();

export const RockdevManualBoulderTrainingItemSchema = z.discriminatedUnion("eligibility", [
  ManualBoulderTrainingBaseSchema.extend({
    eligibility: z.literal("INCLUDED"),
    featureSha256: Sha256Schema,
    spatialBlock: z.string().regex(/^-?[0-9]+:-?[0-9]+$/u),
    partition: z.enum(["TRAIN", "HOLDOUT"]),
  }).strict(),
  ManualBoulderTrainingBaseSchema.extend({
    eligibility: z.enum([
      "UNLOCATED", "OUTSIDE_COVERAGE", "INVALID_ANCESTOR",
      "DETECTOR_ORIGIN_DEDUPLICATED",
    ]),
    exclusionEvidenceSha256: Sha256Schema,
  }).strict(),
]);

export const RockdevManualBoulderExtractionWorkSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal("topomare.rockdev.manual-boulder-extraction-work.v1"),
  workId: UuidSchema,
  boulderId: UuidSchema,
  geometryRevision: RevisionSchema,
  creationOrigin: z.enum(["DIRECT", "MERGIN", "DETECTOR"]),
  location: GeoJsonPointSchema.nullable(),
  ancestorValid: z.boolean(),
  areaBindingId: UuidSchema,
  areaPlaceId: UuidSchema,
  areaGeometryRevision: RevisionSchema,
  sourceReleaseId: UuidSchema,
  analysisCog: DetectorSourceWorkArtifactSchema,
  landAoi: DetectorSourceWorkArtifactSchema,
  workSha256: Sha256Schema,
}).strict();
export type RockdevManualBoulderExtractionWork = z.infer<
  typeof RockdevManualBoulderExtractionWorkSchema
>;

const ManualBoulderEvidenceBaseSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal("topomare.rockdev.manual-boulder-feature-evidence.v1"),
  evidenceId: UuidSchema,
  workId: UuidSchema,
  boulderId: UuidSchema,
  geometryRevision: RevisionSchema,
  areaBindingId: UuidSchema,
  sourceReleaseId: UuidSchema,
  extractorImageDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  extractedAt: IsoDateTimeSchema,
  evidenceSha256: Sha256Schema,
}).strict();

export const RockdevManualBoulderFeatureEvidenceSchema = z.discriminatedUnion("eligibility", [
  ManualBoulderEvidenceBaseSchema.extend({
    eligibility: z.literal("INCLUDED"),
    channels: RockdevTerrainChannelsSchema,
    featureSha256: Sha256Schema,
    spatialBlock: z.string().regex(/^-?[0-9]+:-?[0-9]+$/u),
  }).strict(),
  ManualBoulderEvidenceBaseSchema.extend({
    eligibility: z.enum([
      "UNLOCATED", "OUTSIDE_COVERAGE", "INVALID_ANCESTOR",
      "DETECTOR_ORIGIN_DEDUPLICATED",
    ]),
    exclusionEvidence: z.record(
      z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,127}$/u),
      z.union([z.string().max(2_000), z.number(), z.boolean(), z.null()]),
    ),
  }).strict(),
]);
export type RockdevManualBoulderFeatureEvidence = z.infer<
  typeof RockdevManualBoulderFeatureEvidenceSchema
>;

export const RockdevDetectorTrainingSnapshotV2CreateRequestSchema = z.object({
  mutationId: UuidSchema,
  areaPlaceId: UuidSchema,
  areaGeometryRevision: RevisionSchema,
  sourceReleaseId: UuidSchema,
  cutoffAt: IsoDateTimeSchema,
}).strict();
export type RockdevDetectorTrainingSnapshotV2CreateRequest = z.infer<
  typeof RockdevDetectorTrainingSnapshotV2CreateRequestSchema
>;

export const RockdevDetectorTrainingSnapshotV2Schema = z.object({
  schemaVersion: z.literal(2),
  contract: z.literal(ROCKDEV_DETECTOR_TRAINING_SNAPSHOT_V2_CONTRACT),
  snapshotId: UuidSchema,
  areaPlaceId: UuidSchema,
  areaGeometryRevision: RevisionSchema,
  sourceReleaseId: UuidSchema,
  cutoffAt: IsoDateTimeSchema,
  candidateLabels: z.array(z.object({
    candidateEpoch: z.union([z.literal(1), z.literal(4)]),
    candidateId: UuidSchema,
    resolvedLabelId: UuidSchema,
    effectiveLabel: z.enum(["POSITIVE", "NEGATIVE"]),
    featureSha256: Sha256Schema,
    spatialBlock: z.string().regex(/^-?[0-9]+:-?[0-9]+$/u),
    partition: z.enum(["TRAIN", "HOLDOUT"]),
  }).strict()).max(1_000_000),
  manualBoulders: z.array(RockdevManualBoulderTrainingItemSchema).max(1_000_000),
  split: z.object({
    algorithm: z.literal("sha256-block-mod3-v1"),
    blockSizeMetres: z.literal(2_000),
  }).strict(),
  snapshotSha256: Sha256Schema,
}).strict();
export type RockdevDetectorTrainingSnapshotV2 = z.infer<
  typeof RockdevDetectorTrainingSnapshotV2Schema
>;

export const RockdevDetectorTrainingSnapshotV2CreateResponseSchema = z.object({
  snapshot: RockdevDetectorTrainingSnapshotV2Schema,
  replayed: z.boolean(),
}).strict();
export type RockdevDetectorTrainingSnapshotV2CreateResponse = z.infer<
  typeof RockdevDetectorTrainingSnapshotV2CreateResponseSchema
>;

export const RockdevDetectorTrainingSnapshotPageV2Schema = z.object({
  snapshotId: UuidSchema,
  snapshotSha256: Sha256Schema,
  areaPlaceId: UuidSchema,
  areaGeometryRevision: RevisionSchema,
  sourceReleaseId: UuidSchema,
  cutoffAt: IsoDateTimeSchema,
  labelCount: z.number().int().nonnegative(),
  positiveCount: z.number().int().nonnegative(),
  negativeCount: z.number().int().nonnegative(),
  items: z.array(z.object({
    ordinal: z.number().int().nonnegative(),
    sourceKind: z.enum(["CANDIDATE_LABEL", "MANUAL_BOULDER"]),
    exampleId: UuidSchema,
    candidateEpoch: z.union([z.literal(1), z.literal(4)]).optional(),
    truth: z.boolean(),
    spatialBlock: z.string().regex(/^-?[0-9]+:-?[0-9]+$/u),
    partition: z.enum(["TRAIN", "HOLDOUT"]),
    featureSha256: Sha256Schema,
    channels: RockdevTerrainChannelsSchema,
  }).strict()).max(100),
  nextCursor: z.number().int().nonnegative().optional(),
}).strict();
export type RockdevDetectorTrainingSnapshotPageV2 = z.infer<
  typeof RockdevDetectorTrainingSnapshotPageV2Schema
>;

export const RockdevLnegContextReleaseSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal(ROCKDEV_LNEG_CONTEXT_RELEASE_CONTRACT),
  contextReleaseId: UuidSchema,
  sourceMetadataUrl: z.string().url(),
  lithologyCollectionSha256: Sha256Schema,
  faultCollectionSha256: Sha256Schema,
  featureBatchSha256: Sha256Schema,
  coordinateReferenceSystem: z.literal("EPSG:3763"),
  scaleDenominator: z.literal(1_000_000),
  usageClass: z.literal("NON_COMMERCIAL"),
  registeredAt: IsoDateTimeSchema,
}).strict();
export type RockdevLnegContextRelease = z.infer<typeof RockdevLnegContextReleaseSchema>;

const CredentialFreeLnegHttpsUrlSchema = z.string().url().max(2_048).superRefine((value, context) => {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "LNEG metadata URLs must be credential-free HTTPS without fragments",
    });
  }
});

export const RockdevLnegContextSourceRegistrationRequestSchema = z.object({
  mutationId: UuidSchema,
  release: RockdevLnegContextReleaseSchema.extend({
    sourceMetadataUrl: CredentialFreeLnegHttpsUrlSchema,
  }).strict(),
  lithologyCollectionId: z.string().trim().min(1).max(255),
  faultCollectionId: z.string().trim().min(1).max(255),
  sourceReviewSha256: Sha256Schema,
}).strict();
export type RockdevLnegContextSourceRegistrationRequest = z.infer<
  typeof RockdevLnegContextSourceRegistrationRequestSchema
>;

const ProjectedPositionSchema = z.tuple([
  z.number().finite().min(-10_000_000).max(10_000_000),
  z.number().finite().min(-10_000_000).max(10_000_000),
]);
const ProjectedLineStringCoordinatesSchema = z.array(ProjectedPositionSchema).min(2).max(10_000);
const ProjectedRingSchema = z.array(ProjectedPositionSchema).min(4).max(10_000)
  .refine((ring) => ring[0]![0] === ring.at(-1)![0] && ring[0]![1] === ring.at(-1)![1], {
    message: "projected polygon rings must be closed",
  });
const ProjectedPolygonCoordinatesSchema = z.array(ProjectedRingSchema).min(1).max(100);

export const RockdevLnegContextGeometrySchema = z.union([
  z.object({ type: z.literal("Polygon"), coordinates: ProjectedPolygonCoordinatesSchema }).strict(),
  z.object({
    type: z.literal("MultiPolygon"),
    coordinates: z.array(ProjectedPolygonCoordinatesSchema).min(1).max(100),
  }).strict(),
  z.object({ type: z.literal("LineString"), coordinates: ProjectedLineStringCoordinatesSchema }).strict(),
  z.object({
    type: z.literal("MultiLineString"),
    coordinates: z.array(ProjectedLineStringCoordinatesSchema).min(1).max(1_000),
  }).strict(),
]);

export const RockdevLnegContextFeatureSchema = z.object({
  ordinal: z.number().int().min(0).max(99_999),
  providerFeatureId: z.string().trim().min(1).max(255),
  featureKind: z.enum(["LITHOLOGY", "FAULT"]),
  geometry: RockdevLnegContextGeometrySchema,
  lithology: z.string().trim().min(1).max(240).nullable(),
  geologicalSystem: z.string().trim().min(1).max(120).nullable(),
  sourcePropertiesSha256: Sha256Schema,
  featureSha256: Sha256Schema,
}).strict().superRefine((feature, context) => {
  const polygon = feature.geometry.type === "Polygon" || feature.geometry.type === "MultiPolygon";
  if ((feature.featureKind === "LITHOLOGY") !== polygon) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["geometry"], message: "LNEG feature kind and geometry differ" });
  }
  const classified = feature.lithology !== null && feature.geologicalSystem !== null;
  if ((feature.featureKind === "LITHOLOGY") !== classified) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["lithology"], message: "only lithology polygons carry classified values" });
  }
});
export type RockdevLnegContextFeature = z.infer<typeof RockdevLnegContextFeatureSchema>;

export const RockdevLnegContextFeatureBatchImportSchema = z.object({
  batchId: UuidSchema,
  contextReleaseId: UuidSchema,
  acquiredAt: IsoDateTimeSchema,
  pageCount: z.number().int().min(1).max(100),
  responseBytes: z.number().int().min(1).max(256 * 1_048_576),
  toolImageDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  features: z.array(RockdevLnegContextFeatureSchema).min(1).max(100_000),
  featureBatchSha256: Sha256Schema,
}).strict().superRefine((batch, context) => {
  const ordinals = new Set<number>();
  const identities = new Set<string>();
  batch.features.forEach((feature, index) => {
    if (feature.ordinal !== index || ordinals.has(feature.ordinal)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["features", index, "ordinal"], message: "LNEG feature ordinals must be contiguous" });
    }
    if (identities.has(feature.providerFeatureId)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["features", index, "providerFeatureId"], message: "LNEG provider feature IDs must be unique" });
    }
    ordinals.add(feature.ordinal);
    identities.add(feature.providerFeatureId);
  });
});
export type RockdevLnegContextFeatureBatchImport = z.infer<
  typeof RockdevLnegContextFeatureBatchImportSchema
>;

export const RockdevLnegContextDerivationRequestSchema = z.object({
  mutationId: UuidSchema,
  contextReleaseId: UuidSchema,
  featureBatchId: UuidSchema,
  candidateIds: z.array(UuidSchema).max(10_000).default([]),
  derivedAt: IsoDateTimeSchema,
}).strict().superRefine((request, context) => {
  if (new Set(request.candidateIds).size !== request.candidateIds.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["candidateIds"], message: "candidate IDs must be unique" });
  }
});
export type RockdevLnegContextDerivationRequest = z.infer<
  typeof RockdevLnegContextDerivationRequestSchema
>;

const geologyContextShape = {
  lithology: z.string().trim().min(1).max(240).nullable(),
  geologicalSystem: z.string().trim().min(1).max(120).nullable(),
  provenanceFeatureId: z.string().trim().min(1).max(255).nullable(),
  ambiguous: z.boolean(),
  missing: z.boolean(),
  contactDistanceBand: z.enum(["ON", "LT_25M", "LT_100M", "LT_500M", "GE_500M", "MISSING"]),
  faultDistanceBand: z.enum(["ON", "LT_25M", "LT_100M", "LT_500M", "GE_500M", "MISSING"]),
  contextFeatureSha256: Sha256Schema,
};
function validateGeologyContext(feature: { missing: boolean; ambiguous: boolean; contactDistanceBand: string; lithology: string | null; geologicalSystem: string | null; provenanceFeatureId: string | null }, context: z.RefinementCtx) {
  const absent = feature.lithology === null && feature.geologicalSystem === null &&
    feature.provenanceFeatureId === null;
  const complete = feature.lithology !== null && feature.geologicalSystem !== null && feature.provenanceFeatureId !== null;
  if (feature.missing ? (!absent || feature.ambiguous || feature.contactDistanceBand !== "MISSING") : (!complete || feature.contactDistanceBand === "MISSING")) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["missing"], message: "missing geology context must contain no source values" });
  }
}
export const RockdevGeologyContextSchema = z.object(geologyContextShape).strict().superRefine(validateGeologyContext);
export const RockdevCandidateGeologyContextSchema = z.object({ candidateId: UuidSchema, ...geologyContextShape }).strict().superRefine(validateGeologyContext);

export const RockdevLnegExperimentMetricsSchema = z.object({
  truePositive: z.number().int().nonnegative(),
  falsePositive: z.number().int().nonnegative(),
  trueNegative: z.number().int().nonnegative(),
  falseNegative: z.number().int().nonnegative(),
  precision: z.number().min(0).max(1),
  recall: z.number().min(0).max(1),
  averagePrecision: z.number().min(0).max(1),
  brierScore: z.number().min(0).max(1),
  coverage: z.number().min(0).max(1),
}).strict();

export const RockdevLnegShadowExperimentSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal(ROCKDEV_LNEG_SHADOW_EXPERIMENT_CONTRACT),
  experimentId: UuidSchema,
  trainingSnapshotId: UuidSchema,
  trainingSnapshotSha256: Sha256Schema,
  generationProfileId: UuidSchema,
  generationProfileDigest: Sha256Schema,
  candidateChannelsSha256: Sha256Schema,
  contextReleaseId: UuidSchema,
  contextFeatureBatchSha256: Sha256Schema,
  algorithm: z.object({
    kind: z.literal("L2_LOGISTIC_REGRESSION"),
    implementationDigest: Sha256Schema,
    regularization: z.number().positive().max(100),
    seed: z.number().int().nonnegative().safe(),
    prohibitedInputs: z.tuple([z.literal("UNIT_NAME"), z.literal("FEATURE_ID")]),
  }).strict(),
  baseline: RockdevLnegExperimentMetricsSchema,
  experimental: RockdevLnegExperimentMetricsSchema,
  deltas: z.object({
    precision: z.number().min(-1).max(1),
    recall: z.number().min(-1).max(1),
    averagePrecision: z.number().min(-1).max(1),
    brierScore: z.number().min(-1).max(1),
  }).strict(),
  warnings: z.array(z.enum(["AVERAGE_PRECISION_REGRESSION", "BRIER_SCORE_REGRESSION"])).max(2),
  modelSha256: Sha256Schema,
  publishedAt: IsoDateTimeSchema,
  productionInfluence: z.literal(false),
  reviewerLabel: z.literal("Experimental · 1:1,000,000 · not used for site creation."),
}).strict().superRefine((experiment, context) => {
  const expected = {
    precision: experiment.experimental.precision - experiment.baseline.precision,
    recall: experiment.experimental.recall - experiment.baseline.recall,
    averagePrecision: experiment.experimental.averagePrecision - experiment.baseline.averagePrecision,
    brierScore: experiment.experimental.brierScore - experiment.baseline.brierScore,
  };
  for (const key of Object.keys(expected) as Array<keyof typeof expected>) {
    if (Math.abs(experiment.deltas[key] - expected[key]) > 1e-12) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["deltas", key], message: "experiment delta differs from its metrics" });
    }
  }
  const warnings = [
    ...(expected.averagePrecision < 0 ? ["AVERAGE_PRECISION_REGRESSION" as const] : []),
    ...(expected.brierScore > 0 ? ["BRIER_SCORE_REGRESSION" as const] : []),
  ];
  if (warnings.join("\0") !== experiment.warnings.join("\0")) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["warnings"], message: "experiment regression warnings differ from metric deltas" });
  }
});
export type RockdevLnegShadowExperiment = z.infer<typeof RockdevLnegShadowExperimentSchema>;

export const RockdevLnegModelFeatureSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("LIDAR_ENSEMBLE") }).strict(),
  z.object({ kind: z.literal("LITHOLOGY"), value: z.string().trim().min(1).max(240) }).strict(),
  z.object({ kind: z.literal("GEOLOGICAL_SYSTEM"), value: z.string().trim().min(1).max(120) }).strict(),
  z.object({ kind: z.literal("CONTACT_DISTANCE_BAND"), value: z.enum(["ON", "LT_25M", "LT_100M", "LT_500M", "GE_500M", "MISSING"]) }).strict(),
  z.object({ kind: z.literal("FAULT_DISTANCE_BAND"), value: z.enum(["ON", "LT_25M", "LT_100M", "LT_500M", "GE_500M", "MISSING"]) }).strict(),
  z.object({ kind: z.enum(["MISSING", "AMBIGUOUS"]) }).strict(),
]);

export const RockdevLnegLogisticModelSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal("topomare.rockdev.lneg-logistic-model.v1"),
  featureOrder: z.array(RockdevLnegModelFeatureSchema).min(3).max(1_000),
  weights: z.array(z.number().finite().min(-1_000).max(1_000)).min(3).max(1_000),
  bias: z.number().finite().min(-1_000).max(1_000),
}).strict().superRefine((model, context) => {
  if (model.featureOrder.length !== model.weights.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["weights"], message: "LNEG model weights must match feature order" });
  }
  const identities = model.featureOrder.map((feature) => JSON.stringify(feature));
  if (new Set(identities).size !== identities.length || model.featureOrder[0]?.kind !== "LIDAR_ENSEMBLE") {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["featureOrder"], message: "LNEG model features must be unique and begin with the LiDAR ensemble" });
  }
});
export type RockdevLnegLogisticModel = z.infer<typeof RockdevLnegLogisticModelSchema>;

export const RockdevLnegExperimentalCandidateScoreSchema = z.object({
  candidateId: UuidSchema,
  baselineScore: z.number().min(0).max(1),
  experimentalGeologyScore: z.number().min(0).max(1),
  scoreFeaturesSha256: Sha256Schema,
}).strict();

export const RockdevLnegShadowExperimentPublicationSchema = z.object({
  experiment: RockdevLnegShadowExperimentSchema,
  model: RockdevLnegLogisticModelSchema,
  scores: z.array(RockdevLnegExperimentalCandidateScoreSchema).min(1).max(10_000),
}).strict().superRefine((publication, context) => {
  const candidateIds = publication.scores.map((score) => score.candidateId);
  if (new Set(candidateIds).size !== candidateIds.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["scores"], message: "experimental candidate scores must be unique" });
  }
  if (candidateIds.some((candidateId, index) =>
    index > 0 && candidateIds[index - 1]!.localeCompare(candidateId) >= 0)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["scores"],
      message: "experimental candidate scores must use canonical candidate-ID order",
    });
  }
});
export type RockdevLnegShadowExperimentPublication = z.infer<
  typeof RockdevLnegShadowExperimentPublicationSchema
>;

export function rockdevLnegLogisticProbability(
  modelInput: RockdevLnegLogisticModel,
  baselineScore: number,
  contextInput: z.infer<typeof RockdevGeologyContextSchema>,
): number {
  const model = RockdevLnegLogisticModelSchema.parse(modelInput);
  const geology = RockdevGeologyContextSchema.parse(contextInput);
  const values = model.featureOrder.map((feature) => {
    switch (feature.kind) {
      case "LIDAR_ENSEMBLE": return baselineScore;
      case "LITHOLOGY": return geology.lithology === feature.value ? 1 : 0;
      case "GEOLOGICAL_SYSTEM": return geology.geologicalSystem === feature.value ? 1 : 0;
      case "CONTACT_DISTANCE_BAND": return geology.contactDistanceBand === feature.value ? 1 : 0;
      case "FAULT_DISTANCE_BAND": return geology.faultDistanceBand === feature.value ? 1 : 0;
      case "MISSING": return geology.missing ? 1 : 0;
      case "AMBIGUOUS": return geology.ambiguous ? 1 : 0;
    }
  });
  const logit = values.reduce((sum, value, index) => sum + value * model.weights[index]!, model.bias);
  return 1 / (1 + Math.exp(-Math.max(-40, Math.min(40, logit))));
}

export interface RockdevLnegLogisticTrainingExample {
  exampleId: string;
  truth: boolean;
  partition: "TRAIN" | "HOLDOUT";
  baselineScore: number;
  geology: z.infer<typeof RockdevGeologyContextSchema>;
}

function lnegSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ value >>> 15, value | 1);
    value ^= value + Math.imul(value ^ value >>> 7, value | 61);
    return ((value ^ value >>> 14) >>> 0) / 4_294_967_296;
  };
}

function lnegModelVector(
  model: RockdevLnegLogisticModel,
  example: RockdevLnegLogisticTrainingExample,
): number[] {
  return model.featureOrder.map((feature) => {
    switch (feature.kind) {
      case "LIDAR_ENSEMBLE": return example.baselineScore;
      case "LITHOLOGY": return example.geology.lithology === feature.value ? 1 : 0;
      case "GEOLOGICAL_SYSTEM": return example.geology.geologicalSystem === feature.value ? 1 : 0;
      case "CONTACT_DISTANCE_BAND": return example.geology.contactDistanceBand === feature.value ? 1 : 0;
      case "FAULT_DISTANCE_BAND": return example.geology.faultDistanceBand === feature.value ? 1 : 0;
      case "MISSING": return example.geology.missing ? 1 : 0;
      case "AMBIGUOUS": return example.geology.ambiguous ? 1 : 0;
    }
  });
}

/**
 * The single deterministic LNEG shadow trainer used by both the offline
 * training command and the admission boundary. Keeping it here makes a
 * publication independently reproducible before it can become reviewer
 * visible.
 */
export function rockdevTrainLnegLogisticModel(
  examplesInput: RockdevLnegLogisticTrainingExample[],
  regularization: number,
  seed: number,
): RockdevLnegLogisticModel {
  if (!Number.isFinite(regularization) || regularization <= 0 || regularization > 100 ||
      !Number.isSafeInteger(seed) || seed < 0) {
    throw new TypeError("LNEG training parameters are invalid");
  }
  const examples = examplesInput.map((example) => ({
    exampleId: UuidSchema.parse(example.exampleId),
    truth: z.boolean().parse(example.truth),
    partition: z.enum(["TRAIN", "HOLDOUT"]).parse(example.partition),
    baselineScore: z.number().min(0).max(1).parse(example.baselineScore),
    geology: RockdevGeologyContextSchema.parse(example.geology),
  })).sort((left, right) => left.exampleId.localeCompare(right.exampleId));
  if (new Set(examples.map((example) => example.exampleId)).size !== examples.length) {
    throw new TypeError("LNEG training example IDs must be unique");
  }
  const training = examples.filter((example) => example.partition === "TRAIN");
  if (!training.some((example) => example.truth) ||
      !training.some((example) => !example.truth)) {
    throw new TypeError("LNEG training requires both classes");
  }
  const lithologies = [...new Set(training.flatMap((example) =>
    example.geology.lithology === null ? [] : [example.geology.lithology]))].sort();
  const systems = [...new Set(training.flatMap((example) =>
    example.geology.geologicalSystem === null ? [] : [example.geology.geologicalSystem]))].sort();
  const bands = ["ON", "LT_25M", "LT_100M", "LT_500M", "GE_500M", "MISSING"] as const;
  const featureOrder: RockdevLnegLogisticModel["featureOrder"] = [
    { kind: "LIDAR_ENSEMBLE" },
    ...lithologies.map((value) => ({ kind: "LITHOLOGY" as const, value })),
    ...systems.map((value) => ({ kind: "GEOLOGICAL_SYSTEM" as const, value })),
    ...bands.map((value) => ({ kind: "CONTACT_DISTANCE_BAND" as const, value })),
    ...bands.map((value) => ({ kind: "FAULT_DISTANCE_BAND" as const, value })),
    { kind: "MISSING" },
    { kind: "AMBIGUOUS" },
  ];
  const random = lnegSeededRandom(seed);
  const weights = featureOrder.map(() => (random() - 0.5) * 0.0002);
  let bias = (random() - 0.5) * 0.0002;
  const positiveCount = training.filter((example) => example.truth).length;
  const negativeCount = training.length - positiveCount;
  const positiveWeight = training.length / (2 * positiveCount);
  const negativeWeight = training.length / (2 * negativeCount);
  const draft = (): RockdevLnegLogisticModel => ({
    schemaVersion: 1,
    contract: "topomare.rockdev.lneg-logistic-model.v1",
    featureOrder,
    weights: [...weights],
    bias,
  });
  // Validate once and retain fixed vectors. The optimizer used to reparse the
  // entire model and construct both vectors for every example in every step.
  const initial = RockdevLnegLogisticModelSchema.parse(draft());
  const vectors = training.map(example => lnegModelVector(initial, example));
  for (let iteration = 0; iteration < 1_000; iteration += 1) {
    const gradient = weights.map(() => 0);
    let biasGradient = 0;
    for (let row = 0; row < training.length; row += 1) {
      const example = training[row]!;
      const vector = vectors[row]!;
      const truth = example.truth ? 1 : 0;
      const weight = truth === 1 ? positiveWeight : negativeWeight;
      const logit = vector.reduce((sum, value, index) => sum + value * weights[index]!, bias);
      const probability = 1 / (1 + Math.exp(-Math.max(-40, Math.min(40, logit))));
      const error = weight * (probability - truth) / training.length;
      vector.forEach((value, index) => {
        gradient[index] = gradient[index]! + error * value;
      });
      biasGradient += error;
    }
    weights.forEach((value, index) => {
      weights[index] = value - 0.05 * (gradient[index]! + regularization * value);
    });
    bias -= 0.05 * biasGradient;
  }
  return RockdevLnegLogisticModelSchema.parse(draft());
}

export function rockdevLnegLogisticImplementationSource(): Record<string,string> {
  return { train: rockdevTrainLnegLogisticModel.toString(), probability: rockdevLnegLogisticProbability.toString(),
    vector: lnegModelVector.toString(), random: lnegSeededRandom.toString() };
}

export const RockdevLnegExperimentExposureSchema = z.object({
  exposureId: UuidSchema,
  experimentId: UuidSchema,
  candidateId: UuidSchema,
  reviewerUserId: UuidSchema,
  reviewId: UuidSchema.nullable(),
  exposedAt: IsoDateTimeSchema,
}).strict();
export type RockdevLnegExperimentExposure = z.infer<typeof RockdevLnegExperimentExposureSchema>;
