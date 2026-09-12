import { z } from "zod";
import { IsoDateTimeSchema, UuidSchema } from "./common.js";
import { RockdevPlaceFieldAssignmentMutationResponseSchema } from "./rockdev-offline.js";

export const RockdevPlaceAssignmentStatusSchema = z.enum(["ACTIVE", "EXPIRED", "REVOKED"]);
export const RockdevPlaceAssignmentQuerySchema = z.object({
  placeId: UuidSchema.optional(),
  actorUserId: UuidSchema.optional(),
  status: z.enum(["ALL", "ACTIVE", "EXPIRED", "REVOKED"]).default("ACTIVE"),
  beforeAssignmentId: UuidSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
}).strict();
export type RockdevPlaceAssignmentQuery = z.infer<typeof RockdevPlaceAssignmentQuerySchema>;

export const RockdevPlaceAssignmentAdminViewSchema =
  RockdevPlaceFieldAssignmentMutationResponseSchema.shape.assignment.extend({
    placeName: z.string().min(1).max(240),
    assignedBy: UuidSchema,
    status: RockdevPlaceAssignmentStatusSchema,
    revocation: z.object({
      actorUserId: UuidSchema,
      reason: z.string().min(1).max(2_000),
      occurredAt: IsoDateTimeSchema,
    }).strict().nullable(),
  }).strict().superRefine((value, context) => {
    if ((value.status === "REVOKED") !== (value.revocation !== null) ||
        value.revokedAt !== value.revocation?.occurredAt) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "assignment revocation must match its retained status" });
    }
  });
export type RockdevPlaceAssignmentAdminView = z.infer<typeof RockdevPlaceAssignmentAdminViewSchema>;

export const RockdevPlaceAssignmentListResponseSchema = z.object({
  assignments: z.array(RockdevPlaceAssignmentAdminViewSchema).max(100),
  nextAssignmentId: UuidSchema.nullable(),
}).strict();
export type RockdevPlaceAssignmentListResponse = z.infer<typeof RockdevPlaceAssignmentListResponseSchema>;
