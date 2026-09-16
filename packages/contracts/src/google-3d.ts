import { z } from "zod";

export const GOOGLE_3D_DAILY_LIMIT = 150;
export const GOOGLE_3D_MONTHLY_LIMIT = 4_500;
export const Google3DLoadRequestSchema = z.object({}).strict();
export const Google3DLoadAllowanceSchema = z.discriminatedUnion("allowed", [
  z.object({ allowed: z.literal(true) }).strict(),
  z.object({ allowed: z.literal(false), period: z.enum(["DAY", "MONTH"]), resetsAt: z.string().datetime() }).strict(),
]);
export type Google3DLoadAllowance = z.infer<typeof Google3DLoadAllowanceSchema>;
