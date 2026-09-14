import { z } from "zod";
import { GeoJsonPointSchema, IsoDateTimeSchema, Sha256Schema, UuidSchema } from "./common.js";
import { NationalDetectorWorkSchema, NationalDetectorProfileSchema } from "./rockdev-national-detector.js";
import { RockdevCompactCnnModelSchema, RockdevTerrainChannelsSchema } from "./rockdev-detector.js";

export const NationalManualWorkSchema = z.object({
  work: NationalDetectorWorkSchema,
  boulderId: UuidSchema,
  geometryRevision: z.number().int().nonnegative().safe(),
  location: GeoJsonPointSchema,
}).strict();
export type NationalManualWork = z.infer<typeof NationalManualWorkSchema>;
export const NationalManualReceiptSchema = z.object({
  jobId: UuidSchema, leaseId: UuidSchema, workSha256: Sha256Schema,
  extractorSha256: Sha256Schema, imageDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  channels: RockdevTerrainChannelsSchema.nullable(),
  eligibility: z.enum(["INCLUDED", "OUTSIDE_COVERAGE"]),
}).strict().refine(r => (r.channels !== null) === (r.eligibility === "INCLUDED"), "included examples need complete terrain channels");
export const NationalTrainingItemSchema = z.object({
  exampleId: UuidSchema, evidenceSha256: Sha256Schema,
  sourceKind: z.enum(["CANDIDATE_LABEL", "MANUAL_BOULDER"]),
  truth: z.boolean(), spatialBlock: z.string().regex(/^EPSG:(3763|5014|5015|5016):-?[0-9]+:-?[0-9]+$/u),
  partition: z.enum(["TRAIN", "HOLDOUT"]),
  featureSha256: Sha256Schema, channels: RockdevTerrainChannelsSchema,
}).strict();
export const NationalTrainingSnapshotSchema = z.object({
  schemaVersion: z.literal(1), contract: z.literal("topomare.rockdev.national-training-snapshot.v1"),
  snapshotId: UuidSchema, profile: NationalDetectorProfileSchema, profileSha256: Sha256Schema,
  cutoffAt: IsoDateTimeSchema, items: z.array(NationalTrainingItemSchema).min(1).max(2000),
}).strict();
export type NationalTrainingSnapshot = z.infer<typeof NationalTrainingSnapshotSchema>;
export const NationalTrainingWorkSchema = z.object({
  snapshot: NationalTrainingSnapshotSchema, snapshotSha256: Sha256Schema,
  leaseId: UuidSchema,
}).strict();
export const NationalTrainingMetricsSchema = z.object({
  truePositive: z.number().int().nonnegative(), falsePositive: z.number().int().nonnegative(),
  trueNegative: z.number().int().nonnegative(), falseNegative: z.number().int().nonnegative(),
  predictedPositives: z.number().int().nonnegative(), precision: z.number().min(0).max(1),
}).strict();
export const NationalModelReceiptSchema = z.object({
  schemaVersion: z.literal(1), contract: z.literal("topomare.rockdev.national-model-receipt.v1"),
  snapshotId: UuidSchema, snapshotSha256: Sha256Schema, profileSha256: Sha256Schema,
  model: RockdevCompactCnnModelSchema, modelSha256: Sha256Schema,
  trainerSha256: Sha256Schema, imageDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  seed: z.number().int().nonnegative().max(0xffffffff),
  thresholds: z.object({heuristic:z.literal(0.35),model:z.literal(0.5),ensemble:z.literal(0.55)}).strict(),
  holdout: NationalTrainingMetricsSchema, trainedAt: IsoDateTimeSchema,
}).strict();
export type NationalModelReceipt = z.infer<typeof NationalModelReceiptSchema>;
export const NationalRankingWorkSchema=z.object({snapshotId:UuidSchema,leaseId:UuidSchema,model:RockdevCompactCnnModelSchema,modelSha256:Sha256Schema,
  candidates:z.array(z.object({candidateId:UuidSchema,featureSha256:Sha256Schema,channels:RockdevTerrainChannelsSchema}).strict()).min(1).max(32),
}).strict();
