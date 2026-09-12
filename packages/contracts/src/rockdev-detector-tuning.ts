import { z } from "zod";
import { IsoDateTimeSchema, Sha256Schema, UuidSchema } from "./common.js";
import { RockdevCliffToeApronConfigurationSchema, RockdevDetectorSourceArtifactKindV2Schema,
  RockdevDetectorGenerationActivationSchema } from "./rockdev-detector-generation.js";
import { RockdevActorSchema } from "./rockdev-actor.js";

export const ROCKDEV_TUNING_SEARCH_CONTRACT = "topomare.rockdev.detector-tuning-search.v1" as const;
export const RockdevTuningImageDigestSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/u);
export const RockdevTuningPointSchema = z.tuple([z.number().finite().min(-10_000_000).max(10_000_000), z.number().finite().min(-10_000_000).max(10_000_000)]);
export const RockdevTuningTruthSchema = z.object({
  id: z.string().min(1).max(200), label: z.enum(["POSITIVE", "NEGATIVE"]), point: RockdevTuningPointSchema,
  localeId: z.string().min(1).max(200), block: z.string().min(1).max(200),
}).strict();
const Ring = z.array(RockdevTuningPointSchema).min(4).max(100_000).refine(points =>
  points[0]![0] === points.at(-1)![0] && points[0]![1] === points.at(-1)![1], "coverage rings must be closed");
export const RockdevTuningCoverageGeometrySchema = z.object({ type: z.literal("MultiPolygon"),
  coordinates: z.array(z.array(Ring).min(1).max(10_000)).min(1).max(10_000),
}).strict().superRefine((geometry, context) => {
  if (geometry.coordinates.reduce((sum, polygon) => sum + polygon.reduce((count, ring) => count + ring.length, 0), 0) > 100_000) {
    context.addIssue({ code:z.ZodIssueCode.custom,message:"coverage exceeds its vertex bound" });
  }
});
export const RockdevTuningSourceArtifactSchema = z.object({ kind: RockdevDetectorSourceArtifactKindV2Schema,
  fileName: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/u),
  objectKey: z.string().regex(/^inputs\/[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/u), sha256: Sha256Schema,
  byteSize: z.number().int().positive().safe(),
}).strict().superRefine((artifact, context) => {
  const maximum = artifact.kind === "LIDAR_COG" ? 64 * 1_073_741_824 : artifact.kind === "ACCESS_WAYS" ? 512 * 1_048_576
    : artifact.kind === "SOURCE_MANIFEST" ? 16 * 1_048_576 : 32 * 1_048_576;
  if (artifact.objectKey !== `inputs/${artifact.fileName}` || artifact.byteSize > maximum) {
    context.addIssue({ code:z.ZodIssueCode.custom,message:"source artifact path or size is invalid" });
  }
});
export const RockdevTuningSourceWorkSchema = z.object({ sourceRegistrationId: UuidSchema, sourceReleaseId: UuidSchema,
  imageDigest: RockdevTuningImageDigestSchema, artifacts: z.array(RockdevTuningSourceArtifactSchema).length(4), sourceWorkSha256: Sha256Schema,
}).strict().refine(work => new Set(work.artifacts.map(artifact => artifact.kind)).size === 4 &&
  new Set(work.artifacts.map(artifact => artifact.objectKey)).size === 4, "source work requires four distinct artifacts");
export type RockdevTuningSourceWork = z.infer<typeof RockdevTuningSourceWorkSchema>;
export const RockdevTuningArtifactDigestsSchema = z.object({ SOURCE_MANIFEST: Sha256Schema, LIDAR_COG: Sha256Schema,
  LAND_AOI: Sha256Schema, ACCESS_WAYS: Sha256Schema }).strict();
export const RockdevTuningCoverageReceiptSchema = z.object({ schemaVersion: z.literal(1),
  contract: z.literal("topomare.rockdev.detector-tuning-coverage.v1"), sourceRegistrationId: UuidSchema,
  sourceArtifactDigests: RockdevTuningArtifactDigestsSchema, sourceWorkSha256: Sha256Schema,
  coverage: RockdevTuningCoverageGeometrySchema, readerImageDigest: RockdevTuningImageDigestSchema,
}).strict();
export type RockdevTuningCoverageReceipt = z.infer<typeof RockdevTuningCoverageReceiptSchema>;
export const RockdevTuningCoverageImportResponseSchema = z.object({ sourceRegistrationId: UuidSchema,
  receiptSha256: Sha256Schema, replayed: z.boolean() }).strict();
export const RockdevTuningClaimRequestSchema = z.object({ claimId: UuidSchema, imageDigest: RockdevTuningImageDigestSchema }).strict();
export type RockdevTuningClaimRequest = z.infer<typeof RockdevTuningClaimRequestSchema>;
export const RockdevTuningLeaseSchema = z.object({ eventId: UuidSchema, revision: z.number().int().positive().safe(),
  expiresAt: IsoDateTimeSchema }).strict();
export const RockdevTuningTrainingItemSchema = z.object({ ordinal: z.number().int().min(0).max(9_999),
  truth: RockdevTuningTruthSchema, window: RockdevTuningCoverageGeometrySchema }).strict();
export type RockdevTuningTrainingItem = z.infer<typeof RockdevTuningTrainingItemSchema>;
export const RockdevTuningWorkSchema = z.object({ jobId: UuidSchema, claimId: UuidSchema,
  snapshotSha256: Sha256Schema, imageDigest: RockdevTuningImageDigestSchema, source: RockdevTuningSourceWorkSchema,
  incumbent: RockdevCliffToeApronConfigurationSchema, priorConfigurations: z.array(RockdevCliffToeApronConfigurationSchema).max(15),
  trainingItemCount: z.number().int().min(40).max(10_000), trainingSha256: Sha256Schema,
  workSha256: Sha256Schema, lease: RockdevTuningLeaseSchema }).strict();
export type RockdevTuningWork = z.infer<typeof RockdevTuningWorkSchema>;
export const RockdevTuningTrainingPageRequestSchema = z.object({ claimId: UuidSchema,
  cursor: z.string().regex(/^[A-Za-z0-9_-]{40,512}$/u).optional() }).strict();
export type RockdevTuningTrainingPageRequest = z.infer<typeof RockdevTuningTrainingPageRequestSchema>;
export const RockdevTuningTrainingPageSchema = z.object({ jobId: UuidSchema, claimId: UuidSchema, snapshotSha256: Sha256Schema,
  items: z.array(RockdevTuningTrainingItemSchema).min(1).max(100), nextCursor: z.string().max(512).nullable() }).strict();
export type RockdevTuningTrainingPage = z.infer<typeof RockdevTuningTrainingPageSchema>;
export const RockdevTuningHeartbeatRequestSchema = z.object({ claimId: UuidSchema, eventId: UuidSchema,
  expectedEventId: UuidSchema, expectedRevision: z.number().int().positive().safe(),
  completedTrials: z.number().int().min(0).max(64), phase: z.enum(["TRAINING", "SEARCH", "RECEIPT"]) }).strict();
export type RockdevTuningHeartbeatRequest = z.infer<typeof RockdevTuningHeartbeatRequestSchema>;
export const RockdevTuningHeartbeatResponseSchema = z.object({ jobId: UuidSchema, claimId: UuidSchema,
  lease: RockdevTuningLeaseSchema, replayed: z.boolean() }).strict();
export type RockdevTuningHeartbeatResponse = z.infer<typeof RockdevTuningHeartbeatResponseSchema>;
const Count = z.number().int().nonnegative().max(10_000);
export const RockdevTuningCountsSchema = z.object({ tp: Count, fp: Count, fn: Count, tn: Count }).strict();
export const RockdevTuningMetricsSchema = RockdevTuningCountsSchema.extend({
  balancedAccuracy: z.number().min(0).max(1), precision: z.number().min(0).max(1),
}).strict().superRefine((metrics, context) => {
  if (metrics.tp + metrics.fn === 0 || metrics.tn + metrics.fp === 0 ||
      metrics.balancedAccuracy !== 0.5 * (metrics.tp / (metrics.tp + metrics.fn) + metrics.tn / (metrics.tn + metrics.fp)) ||
      metrics.precision !== (metrics.tp + metrics.fp === 0 ? 1 : metrics.tp / (metrics.tp + metrics.fp))) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "tuning metrics must exactly describe both truth classes" });
  }
});
const GroupId = z.string().min(1).max(200);
export const RockdevTuningEvaluationSchema = z.object({
  overall: RockdevTuningMetricsSchema,
  locales: z.array(z.object({ localeId: GroupId, metrics: RockdevTuningMetricsSchema }).strict()).min(1).max(5_000),
  blocks: z.array(z.object({ block: GroupId, counts: RockdevTuningCountsSchema }).strict()).min(1).max(10_000),
  metricsSha256: Sha256Schema,
}).strict().superRefine((evaluation, context) => {
  if (new Set(evaluation.locales.map(locale => locale.localeId)).size !== evaluation.locales.length ||
      new Set(evaluation.blocks.map(block => block.block)).size !== evaluation.blocks.length ||
      (["tp", "fp", "fn", "tn"] as const).some(key =>
        evaluation.locales.reduce((sum, locale) => sum + locale.metrics[key], 0) !== evaluation.overall[key] ||
        evaluation.blocks.reduce((sum, block) => sum + block.counts[key], 0) !== evaluation.overall[key])) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "tuning groups must partition the exact overall truth" });
  }
});
export const RockdevTuningTrialSchema = z.object({
  index: z.number().int().min(0).max(63), origin: z.enum(["INCUMBENT", "PREVIOUS_PASS", "SEARCH"]),
  configuration: RockdevCliffToeApronConfigurationSchema, configurationSha256: Sha256Schema,
  evaluation: RockdevTuningEvaluationSchema, candidateCount: z.number().int().nonnegative().max(100_000_000),
  candidateSha256: Sha256Schema, matchingSha256: Sha256Schema,
  configurationDistance: z.number().min(0).max(1_000_000),
}).strict().superRefine((trial, context) => {
  if (trial.evaluation.overall.tp + trial.evaluation.overall.fp > trial.candidateCount ||
      (trial.index === 0) !== (trial.origin === "INCUMBENT")) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "tuning trial identity/count binding is inconsistent" });
  }
});
export const RockdevTuningSearchReceiptSchema = z.object({
  schemaVersion: z.literal(1), contract: z.literal(ROCKDEV_TUNING_SEARCH_CONTRACT),
  snapshotSha256: Sha256Schema, imageDigest: RockdevTuningImageDigestSchema,
  optimizerVersion: z.literal("CLIFF_TOE_NSGA2_V1"), seed: Sha256Schema,
  trials: z.array(RockdevTuningTrialSchema).length(64),
  selectedIndex: z.number().int().min(0).max(63), outcome: z.enum(["NO_CHANGE", "CHALLENGER"]),
  receiptSha256: Sha256Schema,
}).strict().superRefine((receipt, context) => {
  if (receipt.trials.some((trial, index) => trial.index !== index) ||
      new Set(receipt.trials.map(trial => trial.configurationSha256)).size !== 64 ||
      (receipt.selectedIndex === 0) !== (receipt.outcome === "NO_CHANGE")) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "a successful tuning search requires 64 unique ordered trials and one selection" });
  }
});
export type RockdevTuningSearchReceipt = z.infer<typeof RockdevTuningSearchReceiptSchema>;
export const RockdevTuningFailureEvidenceSchema = z.object({
  code: z.string().regex(/^[a-z][a-z0-9_]{0,99}$/u), errorSha256: Sha256Schema,
  exitCode: z.number().int().min(-2_147_483_648).max(2_147_483_647).nullable(),
  signal: z.string().regex(/^SIG[A-Z0-9]{1,16}$/u).nullable(), stdoutSha256: Sha256Schema, stderrSha256: Sha256Schema,
  stderrExcerpt: z.string().max(2_000),
}).strict();
export type RockdevTuningFailureEvidence = z.infer<typeof RockdevTuningFailureEvidenceSchema>;
export const RockdevTuningFailureReceiptSchema = z.object({
  schemaVersion: z.literal(1), contract: z.literal(ROCKDEV_TUNING_SEARCH_CONTRACT),
  snapshotSha256: Sha256Schema, imageDigest: RockdevTuningImageDigestSchema,
  optimizerVersion: z.literal("CLIFF_TOE_NSGA2_V1"), seed: Sha256Schema,
  trials: z.array(RockdevTuningTrialSchema).max(64), outcome: z.literal("FAILED"),
  failure: RockdevTuningFailureEvidenceSchema.extend({ phase: z.enum(["INPUT", "CONFIGURATION", "EVALUATION", "REPORTING"]),
    trialIndex: z.number().int().min(0).max(63).nullable(), configuration: RockdevCliffToeApronConfigurationSchema.nullable() }).strict(),
  receiptSha256: Sha256Schema,
}).strict().superRefine((receipt, context) => {
  const { failure, trials } = receipt;
  if (trials.some((trial, index) => trial.index !== index) || new Set(trials.map(trial => trial.configurationSha256)).size !== trials.length ||
      (failure.phase === "INPUT" && (trials.length !== 0 || failure.trialIndex !== null || failure.configuration !== null)) ||
      (failure.phase === "CONFIGURATION" && (trials.length === 64 || failure.trialIndex !== trials.length || failure.configuration !== null)) ||
      (failure.phase === "EVALUATION" && (trials.length === 64 || failure.trialIndex !== trials.length || failure.configuration === null)) ||
      (failure.phase === "REPORTING" && (trials.length === 0 || failure.trialIndex !== trials.length - 1 || failure.configuration === null))) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "failed tuning receipts must retain the exact completed history and failed stage" });
  }
});
export type RockdevTuningFailureReceipt = z.infer<typeof RockdevTuningFailureReceiptSchema>;
export const RockdevTuningReceiptSchema = z.union([RockdevTuningSearchReceiptSchema, RockdevTuningFailureReceiptSchema]);
export type RockdevTuningReceipt = z.infer<typeof RockdevTuningReceiptSchema>;
export const RockdevTuningReceiptImportRequestSchema = z.object({ claimId: UuidSchema,
  canonicalReceipt: z.string().min(1).max(16 * 1_048_576) }).strict();
export type RockdevTuningReceiptImportRequest = z.infer<typeof RockdevTuningReceiptImportRequestSchema>;

export const RockdevTuningPolicyRequestSchema = z.object({
  mutationId: UuidSchema, expectedRevision: z.number().int().nonnegative().safe(), enabled: z.boolean(),
  expectedActivationRevision: z.number().int().nonnegative().safe(),
  reason: z.string().trim().min(1).max(2_000),
}).strict();
export type RockdevTuningPolicyRequest = z.infer<typeof RockdevTuningPolicyRequestSchema>;
export const RockdevTuningPolicySchema = z.object({
  id: UuidSchema, areaPlaceId: UuidSchema, revision: z.number().int().positive().safe(), enabled: z.boolean(),
  reason: z.string().min(1).max(2_000), actor: RockdevActorSchema, createdAt: IsoDateTimeSchema,
  manualActivationId: UuidSchema.nullable(),
}).strict();
export type RockdevTuningPolicy = z.infer<typeof RockdevTuningPolicySchema>;
export const RockdevTuningPolicyResponseSchema = z.object({ profileId: UuidSchema,
  activationRevision: z.number().int().nonnegative().safe(), policy: RockdevTuningPolicySchema, replayed: z.boolean(),
}).strict();
export type RockdevTuningPolicyResponse = z.infer<typeof RockdevTuningPolicyResponseSchema>;
export const RockdevTuningReadinessSchema = z.object({
  ready: z.boolean(), reasons: z.array(z.string().regex(/^[A-Z][A-Z0-9_]{0,79}$/u)).max(30),
  eligible: Count, positive: Count, negative: Count, trainingPositive: Count, trainingNegative: Count,
  holdoutPositive: Count, holdoutNegative: Count, holdoutBlocks: Count, newIdentities: Count,
  nextEligibleAt: IsoDateTimeSchema.nullable(),
}).strict();
export const RockdevTuningJobStateSchema = z.enum(["RUNNING", "VALIDATING", "NO_CHANGE", "ACTIVATED", "REJECTED", "STALE", "FAILED"]);
export const RockdevTuningReceiptImportResponseSchema = z.object({ jobId: UuidSchema, receiptSha256: Sha256Schema,
  accepted: z.boolean(), replayed: z.boolean(), state: RockdevTuningJobStateSchema }).strict();
export type RockdevTuningReceiptImportResponse = z.infer<typeof RockdevTuningReceiptImportResponseSchema>;
const DecisionOutcome = z.enum(["NO_CHANGE", "ACTIVATED", "REJECTED", "STALE", "FAILED"]);
export const RockdevTuningCycleSummarySchema = z.object({
  jobId: UuidSchema, snapshotSha256: Sha256Schema, state: RockdevTuningJobStateSchema,
  createdAt: IsoDateTimeSchema, updatedAt: IsoDateTimeSchema, imageDigest: RockdevTuningImageDigestSchema,
  actor: RockdevActorSchema, incumbentProfileId: UuidSchema, challengerProfileId: UuidSchema.nullable(),
  completedTrials: z.number().int().min(0).max(64),
  parameterChanges: z.array(z.object({ path: z.string().min(1).max(100), baseline: z.number().finite().nullable(), challenger: z.number().finite().nullable() }).strict()).max(33),
  holdout: z.object({ incumbent: RockdevTuningMetricsSchema, challenger: RockdevTuningMetricsSchema,
    incumbentCandidateCount: Count, challengerCandidateCount: Count, candidateLimit: z.number().int().min(0).max(11_000),
    confidenceLowerBound95: z.number().min(-1).max(1), bootstrapSamples: z.literal(10_000),
  }).strict().nullable(),
  decision: z.object({ decisionId: UuidSchema, outcome: DecisionOutcome, decidedAt: IsoDateTimeSchema,
    actor: RockdevActorSchema, reasons: z.array(z.string().min(1).max(200)).max(30), activationId: UuidSchema.nullable(),
  }).strict().nullable(),
}).strict();
export type RockdevTuningCycleSummary = z.infer<typeof RockdevTuningCycleSummarySchema>;
export const RockdevTuningStatusSchema = z.object({
  schemaVersion: z.literal(1), contract: z.literal("topomare.rockdev.detector-tuning-status.v1"),
  profileId: UuidSchema, areaPlaceId: UuidSchema, activeProfileId: UuidSchema.nullable(), activationRevision: z.number().int().nonnegative().safe(),
  policy: RockdevTuningPolicySchema.nullable(), readiness: RockdevTuningReadinessSchema.nullable(),
  blockedReasons: z.array(z.string().regex(/^[A-Z][A-Z0-9_]{0,79}$/u)).max(30),
  currentCycle: RockdevTuningCycleSummarySchema.nullable(),
}).strict();
export type RockdevTuningStatus = z.infer<typeof RockdevTuningStatusSchema>;
export const RockdevTuningHistoryQuerySchema = z.object({ beforeJobId: UuidSchema.optional(),
  beforeActivationRevision: z.coerce.number().int().positive().safe().optional(),
}).strict();
export type RockdevTuningHistoryQuery = z.infer<typeof RockdevTuningHistoryQuerySchema>;
export const RockdevTuningHistorySchema = z.object({
  schemaVersion: z.literal(1), contract: z.literal("topomare.rockdev.detector-tuning-history.v1"),
  profileId: UuidSchema, areaPlaceId: UuidSchema,
  cycles: z.array(RockdevTuningCycleSummarySchema).max(20), nextJobId: UuidSchema.nullable(),
  activations: z.array(RockdevDetectorGenerationActivationSchema).max(25), nextActivationRevision: z.number().int().positive().safe().nullable(),
}).strict();
export type RockdevTuningHistory = z.infer<typeof RockdevTuningHistorySchema>;
