import { z } from "zod";
import { IsoDateTimeSchema, UuidSchema } from "./common.js";
import { DrawpileUsernameSchema } from "./drawpile.js";

export const RockdevDrawpileIdentityQuerySchema = z.object({
  q: z.string().trim().toLowerCase().max(36).regex(/^[a-z0-9_-]*$/u).default(""),
  beforeUserId: UuidSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
}).strict();
export type RockdevDrawpileIdentityQuery = z.infer<typeof RockdevDrawpileIdentityQuerySchema>;

export const RockdevDrawpileIdentityAdminViewSchema = z.object({
  userId: UuidSchema,
  alias: DrawpileUsernameSchema,
  provisionedByUserId: UuidSchema,
  provisionedAt: IsoDateTimeSchema,
  provisioningAuditEventId: z.string().regex(/^[1-9][0-9]{0,18}$/u),
}).strict();
export type RockdevDrawpileIdentityAdminView = z.infer<typeof RockdevDrawpileIdentityAdminViewSchema>;

export const RockdevDrawpileIdentityPageSchema = z.object({
  identities: z.array(RockdevDrawpileIdentityAdminViewSchema).max(100),
  nextUserId: UuidSchema.nullable(),
}).strict();
