import { z } from "zod";
import { IsoDateTimeSchema, NonEmptyIdentifierSchema, Sha256Schema, UuidSchema } from "./common.js";
import { RockdevActorSchema } from "./rockdev-actor.js";
import { RockdevDetectorSourceArtifactKindV2Schema, RockdevDetectorGenerationJobStateSchema } from "./rockdev-detector-generation.js";

const Count = z.number().int().nonnegative().safe();
export const RockdevDetectorAreaQuerySchema = z.object({ areaPlaceId: UuidSchema.optional() }).strict();
export const RockdevDetectorSourcesV3QuerySchema = RockdevDetectorAreaQuerySchema.extend({ beforeSourceId: UuidSchema.optional() }).strict();
export const RockdevDetectorRunsV3QuerySchema = RockdevDetectorAreaQuerySchema.extend({ beforeJobId: UuidSchema.optional() }).strict();
export const RockdevDetectorModelsV3QuerySchema = RockdevDetectorAreaQuerySchema.extend({ beforeReceiptId: UuidSchema.optional() }).strict();
export type RockdevDetectorSourcesV3Query = z.infer<typeof RockdevDetectorSourcesV3QuerySchema>;
export type RockdevDetectorRunsV3Query = z.infer<typeof RockdevDetectorRunsV3QuerySchema>;
export type RockdevDetectorModelsV3Query = z.infer<typeof RockdevDetectorModelsV3QuerySchema>;
export const RockdevDetectorSnapshotsV3QuerySchema = RockdevDetectorAreaQuerySchema.extend({ beforeSnapshotId: UuidSchema.optional() }).strict();
export type RockdevDetectorSnapshotsV3Query = z.infer<typeof RockdevDetectorSnapshotsV3QuerySchema>;
export const RockdevDetectorSnapshotV3ViewSchema = z.object({
  snapshotId: UuidSchema, areaPlaceId: UuidSchema, areaName: z.string().min(1).max(240), sourceReleaseId: UuidSchema,
  snapshotSha256: Sha256Schema, examples: Count, positive: Count, negative: Count, manualBoulders: Count,
  modelVersion: NonEmptyIdentifierSchema.nullable(), stale: z.boolean(), ready: z.boolean(),
  cutoffAt: IsoDateTimeSchema, createdAt: IsoDateTimeSchema, createdBy: RockdevActorSchema,
}).strict();
export type RockdevDetectorSnapshotV3View = z.infer<typeof RockdevDetectorSnapshotV3ViewSchema>;
export const RockdevDetectorSnapshotsV3ResponseSchema = z.object({
  snapshots: z.array(RockdevDetectorSnapshotV3ViewSchema).max(25), nextSnapshotId: UuidSchema.nullable(),
}).strict();

export const RockdevDetectorSourceV3ViewSchema = z.object({
  sourceRegistrationId: UuidSchema, sourceReleaseId: UuidSchema, areaPlaceId: UuidSchema,
  areaName: z.string().min(1).max(240), areaGeometryRevision: Count,
  provider: z.string().max(255), dataset: z.string().max(255), manifestSha256: Sha256Schema,
  registeredBy: RockdevActorSchema, registeredAt: IsoDateTimeSchema, approvedAt: IsoDateTimeSchema.nullable(),
  current: z.boolean(),
  artifacts: z.array(z.object({ kind: RockdevDetectorSourceArtifactKindV2Schema,
    fileName: z.string().min(1).max(255), sha256: Sha256Schema, byteSize: Count }).strict()).max(4),
}).strict();
export type RockdevDetectorSourceV3View = z.infer<typeof RockdevDetectorSourceV3ViewSchema>;
export const RockdevDetectorSourcesV3ResponseSchema = z.object({
  sources: z.array(RockdevDetectorSourceV3ViewSchema).max(100), nextSourceId: UuidSchema.nullable(),
}).strict();

export const RockdevDetectorRunV3ViewSchema = z.object({
  jobId: UuidSchema, runId: UuidSchema.nullable(), areaPlaceId: UuidSchema, areaName: z.string().min(1).max(240),
  profileId: UuidSchema, profileName: z.string().min(1).max(120), profileDigest: Sha256Schema,
  sourceReleaseId: UuidSchema, mode: z.enum(["SHADOW", "AUTO_CREATE"]),
  state: RockdevDetectorGenerationJobStateSchema, queuedAt: IsoDateTimeSchema, statusAt: IsoDateTimeSchema, queuedBy: RockdevActorSchema,
  modelVersion: NonEmptyIdentifierSchema.nullable(), receiptSha256: Sha256Schema.nullable(),
  counts: z.object({ candidates: Count, passing: Count, created: Count, suppressed: Count, remaining: Count }).strict(),
  canContinue: z.boolean(), failureCode: z.string().max(128).nullable(),
}).strict();
export type RockdevDetectorRunV3View = z.infer<typeof RockdevDetectorRunV3ViewSchema>;
export const RockdevDetectorRunsV3ResponseSchema = z.object({
  runs: z.array(RockdevDetectorRunV3ViewSchema).max(25), nextJobId: UuidSchema.nullable(),
}).strict();

export const RockdevDetectorModelV3ViewSchema = z.object({
  receiptId: UuidSchema, modelVersion: NonEmptyIdentifierSchema, modelSha256: Sha256Schema,
  areaPlaceId: UuidSchema, areaName: z.string().min(1).max(240), sourceReleaseId: UuidSchema,
  snapshotId: UuidSchema, snapshotSha256: Sha256Schema, publishedAt: IsoDateTimeSchema,
  state: z.enum(["PUBLISHED", "ACTIVE", "STALE"]), examples: Count, positive: Count, negative: Count,
  predictedPositives: Count, precision: z.number().min(0).max(1), shadowGatePassed: z.boolean(),
  activation: z.object({ id: UuidSchema, shadowRunId: UuidSchema, actor: RockdevActorSchema, activatedAt: IsoDateTimeSchema }).strict().nullable(),
}).strict();
export type RockdevDetectorModelV3View = z.infer<typeof RockdevDetectorModelV3ViewSchema>;
export const RockdevDetectorModelsV3ResponseSchema = z.object({
  models: z.array(RockdevDetectorModelV3ViewSchema).max(25), nextReceiptId: UuidSchema.nullable(),
}).strict();

export const RockdevDetectorStatusV3ResponseSchema = z.object({
  schemaVersion: z.literal(3), contract: z.literal("topomare.rockdev.detector-status.v3"),
  hasCandidates: z.boolean(),
  state: z.enum(["UNSEEDED", "AWAITING_SOURCE_APPROVAL", "READY_FOR_SCAN", "SCANNING", "FIELD_REVIEW", "TRAINING_READY", "MODEL_VALIDATING", "ACTIVE", "FAILED"]),
  area: z.object({ placeId: UuidSchema, name: z.string().min(1).max(240), current: z.boolean() }).strict().nullable(),
  sourceReleaseId: UuidSchema.nullable(), latestRunId: UuidSchema.nullable(), activeModelVersion: NonEmptyIdentifierSchema.nullable(),
  counts: z.object({ candidates: Count, featureComplete: Count, resolved: Count, positive: Count, negative: Count }).strict(),
  trainingSnapshot: z.object({ snapshotId: UuidSchema, examples: Count, positive: Count, negative: Count,
    manualBoulders: Count, trained: z.boolean(), stale: z.boolean(), ready: z.boolean() }).strict().nullable(),
  activationGate: z.object({ requiredPredictedPositives: z.literal(100), requiredPrecision: z.literal(0.75),
    predictedPositives: Count, precision: z.number().min(0).max(1), ready: z.boolean() }).strict(),
  failure: z.object({ code: z.string().max(128), occurredAt: IsoDateTimeSchema }).strict().nullable(),
}).strict();
export type RockdevDetectorStatusV3Response = z.infer<typeof RockdevDetectorStatusV3ResponseSchema>;
export const RockdevDetectorStatusV4ResponseSchema = RockdevDetectorStatusV3ResponseSchema.extend({
  schemaVersion:z.literal(4),contract:z.literal("topomare.rockdev.detector-status.v4"),
  territories:z.array(z.object({territory:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,239}$/u),paused:z.boolean(),priority:z.number().int(),
    total:Count,completed:Count,active:Count,failed:Count}).strict()).length(3),
}).strict();
export type RockdevDetectorStatusV4Response=z.infer<typeof RockdevDetectorStatusV4ResponseSchema>;
export type RockdevCurrentDetectorStatus=RockdevDetectorStatusV3Response|RockdevDetectorStatusV4Response;
