import { z } from "zod";
import { GeoJsonPointSchema, IsoDateTimeSchema, Sha256Schema, UuidSchema } from "./common.js";
import {
  RockdevGeologyContextSchema, RockdevLnegExperimentMetricsSchema, RockdevLnegContextReleaseSchema,
  RockdevLnegExperimentalCandidateScoreSchema, RockdevLnegLogisticModelSchema,
} from "./rockdev-detector-generation.js";

export const RockdevLnegPrepareRequestSchema = z.object({
  mutationId: UuidSchema, trainingReceiptId: UuidSchema, generationProfileId: UuidSchema,
  candidateRunId: UuidSchema, contextReleaseId: UuidSchema, featureBatchId: UuidSchema,
  regularization: z.number().positive().max(100).default(0.0001),
}).strict();
export type RockdevLnegPrepareRequest = z.infer<typeof RockdevLnegPrepareRequestSchema>;

export const RockdevLnegTrainingBasisSchema = z.object({
  trainingSnapshotId: UuidSchema, trainingSnapshotSha256: Sha256Schema,
  trainingReceiptId: UuidSchema, trainingReceiptSha256: Sha256Schema,
  baselineModelVersion: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$/u), baselineModelSha256: Sha256Schema,
  areaBindingId: UuidSchema, sourceRegistrationId: UuidSchema, sourceReleaseId: UuidSchema,
  generationProfileId: UuidSchema, generationProfileDigest: Sha256Schema, candidateRunId: UuidSchema,
  contextReleaseId: UuidSchema, featureBatchId: UuidSchema, featureBatchSha256: Sha256Schema,
  sourceReviewSha256: Sha256Schema,
}).strict();

export const RockdevLnegTrainingExampleSchema = z.object({
  ordinal: z.number().int().nonnegative(), exampleId: UuidSchema, subjectId: UuidSchema,
  sourceKind: z.enum(["MANUAL_BOULDER", "CANDIDATE_LABEL"]),
  geometryRevision: z.number().int().positive().nullable(),
  truth: z.boolean(), partition: z.enum(["TRAIN", "HOLDOUT"]),
  featureSha256: Sha256Schema, location: GeoJsonPointSchema,
  baselineScore: z.number().min(0).max(1), geology: RockdevGeologyContextSchema,
}).strict().superRefine((example, context) => {
  if ((example.sourceKind === "MANUAL_BOULDER") !== example.truth ||
      (example.sourceKind === "MANUAL_BOULDER") !== (example.geometryRevision !== null)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "LNEG examples require manual-Boulder positives and current candidate negatives" });
  }
});

export const RockdevLnegPredictionInputSchema = z.object({
  candidateId: UuidSchema, featureSha256: Sha256Schema, location: GeoJsonPointSchema,
  baselineScore: z.number().min(0).max(1), geology: RockdevGeologyContextSchema,
}).strict();

export const RockdevLnegTrainingInputSchema = z.object({
  schemaVersion: z.literal(2), contract: z.literal("topomare.rockdev.lneg-shadow-training-request.v2"),
  experimentId: UuidSchema, preparedBy: UuidSchema, preparedAt: IsoDateTimeSchema,
  basis: RockdevLnegTrainingBasisSchema, regularization: z.number().positive().max(100),
  examples: z.array(RockdevLnegTrainingExampleSchema).min(4).max(10_000),
  candidates: z.array(RockdevLnegPredictionInputSchema).min(1).max(10_000),
}).strict().superRefine((input, context) => {
  const ids = input.examples.map(example => example.exampleId);
  if (new Set(ids).size !== ids.length || input.examples.some((example, index) => example.ordinal !== index)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["examples"], message: "Frozen examples require unique evidence and contiguous ordinals" });
  }
  const candidateIds = input.candidates.map(candidate => candidate.candidateId);
  if (candidateIds.some((id, index) => index > 0 && candidateIds[index - 1]! >= id)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["candidates"], message: "Prediction candidates require unique canonical identity order" });
  }
  for (const partition of ["TRAIN", "HOLDOUT"] as const) {
    if (![true, false].every(truth => input.examples.some(example => example.partition === partition && example.truth === truth))) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["examples"], message: "Training and holdout partitions must each contain both classes" });
    }
  }
});
export type RockdevLnegTrainingInput = z.infer<typeof RockdevLnegTrainingInputSchema>;

export const RockdevLnegPreparedInputSchema = z.object({
  input: RockdevLnegTrainingInputSchema, inputSha256: Sha256Schema, replayed: z.boolean(),
}).strict();
export type RockdevLnegPreparedInput = z.infer<typeof RockdevLnegPreparedInputSchema>;

export const RockdevLnegCurrentExperimentSchema = z.object({
  schemaVersion: z.literal(2), contract: z.literal("topomare.rockdev.lneg-shadow-experiment.v2"),
  experimentId: UuidSchema, inputSha256: Sha256Schema, basis: RockdevLnegTrainingBasisSchema,
  trainingCount: z.number().int().min(2).max(10_000), holdoutCount: z.number().int().min(2).max(10_000),
  candidateCount: z.number().int().min(1).max(10_000),
  algorithm: z.object({ kind: z.literal("L2_LOGISTIC_REGRESSION"), implementationDigest: Sha256Schema,
    regularization: z.number().positive().max(100), seed: z.number().int().nonnegative().safe(),
    prohibitedInputs: z.tuple([z.literal("UNIT_NAME"), z.literal("FEATURE_ID")]),
  }).strict(),
  baseline: RockdevLnegExperimentMetricsSchema, experimental: RockdevLnegExperimentMetricsSchema,
  deltas: z.object({ precision: z.number().min(-1).max(1), recall: z.number().min(-1).max(1),
    averagePrecision: z.number().min(-1).max(1), brierScore: z.number().min(-1).max(1) }).strict(),
  warnings: z.array(z.enum(["AVERAGE_PRECISION_REGRESSION", "BRIER_SCORE_REGRESSION"])).max(2),
  modelSha256: Sha256Schema, preparedBy: UuidSchema, preparedAt: IsoDateTimeSchema,
  productionInfluence: z.literal(false),
  reviewerLabel: z.literal("Experimental · 1:1,000,000 · not used for place creation."),
}).strict().superRefine((experiment, context) => {
  for (const key of ["precision", "recall", "averagePrecision", "brierScore"] as const) {
    if (Math.abs(experiment.deltas[key] - (experiment.experimental[key] - experiment.baseline[key])) > 1e-12) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["deltas", key], message: "Metric delta does not match the retained comparison" });
    }
  }
  const warnings = [
    ...(experiment.deltas.averagePrecision < 0 ? ["AVERAGE_PRECISION_REGRESSION"] : []),
    ...(experiment.deltas.brierScore > 0 ? ["BRIER_SCORE_REGRESSION"] : []),
  ];
  if (warnings.join("|") !== experiment.warnings.join("|")) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["warnings"], message: "Regression warnings must match the retained metrics" });
  }
});
export type RockdevLnegCurrentExperiment = z.infer<typeof RockdevLnegCurrentExperimentSchema>;

export const RockdevLnegCurrentPublicationSchema = z.object({
  experiment: RockdevLnegCurrentExperimentSchema, model: RockdevLnegLogisticModelSchema,
  scores: z.array(RockdevLnegExperimentalCandidateScoreSchema).min(1).max(10_000),
}).strict().superRefine((publication, context) => {
  const ids = publication.scores.map(score => score.candidateId);
  if (ids.length !== publication.experiment.candidateCount || ids.some((id, index) => index > 0 && ids[index - 1]! >= id)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["scores"], message: "Prediction scores must match the experiment count and canonical candidate order" });
  }
});
export type RockdevLnegCurrentPublication = z.infer<typeof RockdevLnegCurrentPublicationSchema>;

export const RockdevLnegHistoryQuerySchema = z.object({
  beforeId: UuidSchema.optional(), limit: z.coerce.number().int().min(1).max(50).default(20),
}).strict();
export const RockdevLnegExperimentHistorySchema = z.object({
  experiments: z.array(z.object({ experiment: RockdevLnegCurrentExperimentSchema,
    publishedBy: UuidSchema, publishedAt: IsoDateTimeSchema, current: z.boolean(),
  }).strict()).max(50), nextBeforeId: UuidSchema.nullable(),
}).strict();

export const RockdevLnegPublicationResponseSchema = z.object({
  experiment: RockdevLnegCurrentExperimentSchema, publishedBy: UuidSchema, publishedAt: IsoDateTimeSchema, replayed: z.boolean(),
}).strict();
export const RockdevLnegInputHistorySchema = z.object({
  inputs: z.array(z.object({ experimentId: UuidSchema, inputSha256: Sha256Schema, preparedBy: UuidSchema,
    preparedAt: IsoDateTimeSchema, basis: RockdevLnegTrainingBasisSchema, examples: z.number().int().min(4).max(10_000),
    candidates: z.number().int().min(1).max(10_000), published: z.boolean(),
  }).strict()).max(50), nextBeforeId: UuidSchema.nullable(),
}).strict();
export const RockdevLnegContextHistorySchema = z.object({
  batches: z.array(z.object({ batchId: UuidSchema, release: RockdevLnegContextReleaseSchema,
    featureCount: z.number().int().min(1).max(100_000), acquiredAt: IsoDateTimeSchema,
    sourceReviewSha256: Sha256Schema, registeredBy: UuidSchema,
    lithologyCollectionId: z.string().min(1).max(255), faultCollectionId: z.string().min(1).max(255),
  }).strict()).max(50), nextBeforeId: UuidSchema.nullable(),
}).strict();
