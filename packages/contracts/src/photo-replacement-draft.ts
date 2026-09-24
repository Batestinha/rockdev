import { z } from "zod";
import { UuidSchema } from "./common.js";

export const RockdevPhotoReplacementDraftSchema = z.object({
  schemaVersion: z.literal(1),
  replacementId: UuidSchema,
  sourcePhotoId: UuidSchema,
  state: z.enum(["AWAITING_UPLOAD", "REDRAWING", "PUBLISHING", "CATALOG_PUBLISHED", "COMPLETED", "CANCELLED"]),
  candidatePhotoId: UuidSchema.nullable(),
  candidateDrawingId: UuidSchema.nullable(),
  activeProblemCount: z.number().int().nonnegative().safe(),
  requiresCatalogPublication: z.boolean(),
  problems: z.array(z.object({
    sourceProblemId: UuidSchema,
    stableCode: z.string().regex(/^R[0-9]{3,}$/u),
    problemName: z.string().min(1),
    candidateProblemId: UuidSchema.nullable().optional(),
  }).strict()),
}).strict();
export type RockdevPhotoReplacementDraft = z.infer<typeof RockdevPhotoReplacementDraftSchema>;
