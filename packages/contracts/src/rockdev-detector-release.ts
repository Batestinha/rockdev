import { z } from "zod";
import { IsoDateTimeSchema, NonEmptyIdentifierSchema, Sha256Schema, UuidSchema } from "./common.js";
import { RockdevDetectorSourceV2Schema } from "./rockdev-detector-generation.js";

const Count = z.number().int().nonnegative().safe();
export const RockdevDetectorSeedReceiptV2Schema = z.object({
  schemaVersion: z.literal(2), contract: z.literal("topomare.rockdev.detector-artifact-seed-receipt.v2"),
  kind: z.literal("SOURCE"), registrationSha256: Sha256Schema, manifestSha256: Sha256Schema,
  artifacts: z.array(z.object({ targetFile: z.string().regex(/^inputs\/[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/u),
    sha256: Sha256Schema, byteSize: z.number().int().positive().max(64 * 1_073_741_824) }).strict()).length(5),
}).strict();
export const RockdevDetectorWorkerReceiptV4Schema = z.object({
  schemaVersion: z.literal(4), contract: z.literal("topomare.rockdev.terrain-detector-receipt.v4"),
  jobSha256: Sha256Schema, runId: UuidSchema, receiptSha256: Sha256Schema,
  generatedCandidateSetSha256: Sha256Schema, submittedAt: IsoDateTimeSchema,
}).strict();
export const RockdevDetectorReleaseRunSchema = z.object({
  runId: UuidSchema, jobId: UuidSchema, jobSha256: Sha256Schema, receiptSha256: Sha256Schema,
  runSha256: Sha256Schema,
  candidatesSha256: Sha256Schema, mode: z.enum(["SHADOW","AUTO_CREATE"]), succeeded: z.boolean(),
  candidateCount: Count, featureCount: Count, featureComplete: z.boolean(),
}).strict();
export type RockdevDetectorReleaseRun = z.infer<typeof RockdevDetectorReleaseRunSchema>;
export const RockdevDetectorRolloutEvidenceV3Schema = z.object({
  schemaVersion: z.literal(3), contract: z.literal("topomare.rockdev.detector-rollout-evidence.v3"),
  source: RockdevDetectorSourceV2Schema, registrationSha256: Sha256Schema, sourceRegistrationId: UuidSchema.nullable(),
  sourceRegistered: z.boolean(), sourceArtifactsExact: z.boolean(), sourceApproved: z.boolean(), sourceCurrent: z.boolean(),
  scan: RockdevDetectorReleaseRunSchema.nullable(),
  active: z.object({ modelVersion: NonEmptyIdentifierSchema, modelSha256: Sha256Schema,
    trainingReceiptSha256: Sha256Schema, snapshotSha256: Sha256Schema, shadowEligible: z.boolean(),
    shadow: RockdevDetectorReleaseRunSchema, automatic: RockdevDetectorReleaseRunSchema.nullable(),
    createdSectorCount: Count, remainingCount: Count,
  }).strict().nullable(),
}).strict();
export type RockdevDetectorRolloutEvidenceV3 = z.infer<typeof RockdevDetectorRolloutEvidenceV3Schema>;
