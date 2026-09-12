import { z } from "zod";
import { GeoJsonPointSchema, IsoDateTimeSchema, Sha256Schema, UuidSchema } from "./common.js";

export const RockdevLegacyArchiveCategorySchema = z.enum([
  "TIMELINE", "MERGIN", "MEDIA", "TOPO", "DRAWPILE", "PROMOTION", "DETECTOR", "AUDIT", "OUTBOX",
]);
export const RockdevLegacyArchiveQuerySchema = z.object({
  q: z.string().trim().max(200).default(""),
  kind: z.enum(["ALL", "SITE", "BOULDER"]).default("ALL"),
  siteId: UuidSchema.optional(),
  beforeRetirementId: UuidSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
}).strict();
export type RockdevLegacyArchiveQuery = z.infer<typeof RockdevLegacyArchiveQuerySchema>;

const ArchiveState = z.enum(["POTENTIAL_UNVISITED", "SCOUTED", "BUSTED", "DEVELOPMENT_STARTED", "DEVELOPMENT_ADVANCED"]);
export const RockdevLegacyRetirementSchema = z.object({
  retirementId: UuidSchema, cutoverId: UuidSchema, kind: z.enum(["SITE", "BOULDER"]),
  siteId: UuidSchema, boulderId: UuidSchema.nullable(), aggregateSha256: Sha256Schema, retiredAt: IsoDateTimeSchema,
  snapshot: z.object({
    name: z.string().min(1).max(480), location: GeoJsonPointSchema.nullable(),
    state: ArchiveState.nullable(), potential: z.number().int().min(1).max(3).nullable(),
    aggregateRevision: z.number().int().positive(), archivedAt: IsoDateTimeSchema.nullable(),
    sourceKind: z.string().min(1).max(40), sourceProjectId: z.string().min(1).max(510).nullable(),
    sourceFeatureId: UuidSchema.nullable(), sourceVersion: z.number().int().nonnegative().nullable(),
    createdBy: UuidSchema.nullable(), createdAt: IsoDateTimeSchema,
  }).strict(),
}).strict().superRefine((value, context) => {
  if ((value.kind === "BOULDER") !== (value.boulderId !== null)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Retirement kind must match the retained identity" });
  }
});
export type RockdevLegacyRetirement = z.infer<typeof RockdevLegacyRetirementSchema>;
export const RockdevLegacyArchivePageSchema = z.object({
  retirements: z.array(RockdevLegacyRetirementSchema).max(100), nextRetirementId: UuidSchema.nullable(),
}).strict();

const EvidenceFieldSchema = z.object({
  // PostgreSQL counts code points; JS counts UTF-16 units. Retain all text in
  // the bounded 2,000-character SQL previews, including supplementary planes.
  label: z.string().min(1).max(80), value: z.union([z.string().max(4_000), z.number().finite(), z.boolean(), z.null()]),
}).strict();
const EvidenceKeySchema = z.string().regex(/^[A-Z][A-Z0-9_]*:[a-zA-Z0-9-]{1,80}$/u).max(160);
export const RockdevLegacyArchiveEvidenceQuerySchema = z.object({
  category: RockdevLegacyArchiveCategorySchema,
  retirementId: UuidSchema.optional(),
  beforeKey: EvidenceKeySchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
}).strict();
export type RockdevLegacyArchiveEvidenceQuery = z.infer<typeof RockdevLegacyArchiveEvidenceQuerySchema>;
export const RockdevLegacyArchiveEvidenceSchema = z.object({
  key: EvidenceKeySchema, kind: z.string().regex(/^[A-Z][A-Z0-9_]*$/u).max(80),
  id: z.string().regex(/^[a-zA-Z0-9-]{1,80}$/u), occurredAt: IsoDateTimeSchema,
  actorUserId: UuidSchema.nullable(), fields: z.array(EvidenceFieldSchema).max(24),
  photoId: UuidSchema.nullable(), retirementId: UuidSchema.nullable(),
}).strict().superRefine((value, context) => {
  if (value.key !== `${value.kind}:${value.id}` || (value.photoId !== null && value.retirementId === null)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Archive evidence identity is inconsistent" });
  }
});
export type RockdevLegacyArchiveEvidence = z.infer<typeof RockdevLegacyArchiveEvidenceSchema>;
export const RockdevLegacyArchiveEvidencePageSchema = z.object({
  category: RockdevLegacyArchiveCategorySchema, retirementId: UuidSchema.nullable(),
  records: z.array(RockdevLegacyArchiveEvidenceSchema).max(100), nextKey: EvidenceKeySchema.nullable(),
}).strict();

export const RockdevLegacyArchiveOverviewSchema = z.object({
  cutover: z.object({ id: UuidSchema, activatedAt: IsoDateTimeSchema, activatedBy: UuidSchema,
    protectedBackupSha256: Sha256Schema, drainedOfflineSha256: Sha256Schema, drainedMerginSha256: Sha256Schema,
    siteCount: z.number().int().nonnegative(), boulderCount: z.number().int().nonnegative(),
  }).strict().nullable(),
  detectorRetirement: z.object({ id: UuidSchema, retiredAt: IsoDateTimeSchema, retiredBy: UuidSchema,
    manifestSha256: Sha256Schema, runCount: z.number().int().nonnegative(), candidateCount: z.number().int().nonnegative(),
    candidateIdsSha256: Sha256Schema, featuresSha256: Sha256Schema,
  }).strict().nullable(),
  clientRetirement: z.object({ id: UuidSchema, activatedAt: IsoDateTimeSchema, activatedBy: UuidSchema,
    hierarchyCutoverId: UuidSchema, detectorRetirementId: UuidSchema, evidenceSha256: Sha256Schema,
  }).strict().nullable(),
}).strict();
