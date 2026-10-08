import {z} from 'zod';
import {Google3DLoadAllowanceSchema} from './google-3d.js';

const Id=z.string().uuid(),Version=z.number().int().positive().safe();
export const Google3DConfigurationSchema=z.object({
  selectionRevision:Version,available:z.boolean(),
}).strict();
// Opt-in v2 response: retain the original strict response for already-open tabs.
export const Google3DAvailabilitySchema=Google3DConfigurationSchema.extend({
  allowance:Google3DLoadAllowanceSchema,
}).strict();
export type Google3DAvailability=z.infer<typeof Google3DAvailabilitySchema>;
export const Google3DStartRequestSchema=z.object({
  requestId:Id,sessionId:Id,selectionRevision:Version,previousAttemptId:Id.optional(),
}).strict();
export const Google3DTestRequestSchema=Google3DStartRequestSchema.omit({previousAttemptId:true}).extend({
  accountId:Id,credentialVersion:Version,
}).strict();
export const Google3DAttemptSchema=z.object({
  attemptId:Id,accountId:Id,credentialVersion:Version,selectionRevision:Version,
  label:z.string().min(1).max(120),apiKey:z.string().min(20).max(200),expiresAt:z.string().datetime(),
}).strict();
export const Google3DObservationSchema=z.object({
  attemptId:Id,result:z.enum(['VALID','INVALID','UNKNOWN_ERROR','BROWSER_UNSUPPORTED','QUOTA_EXCEEDED']),
}).strict();
export type Google3DStartRequest=z.infer<typeof Google3DStartRequestSchema>;
export type Google3DTestRequest=z.infer<typeof Google3DTestRequestSchema>;
export type Google3DAttempt=z.infer<typeof Google3DAttemptSchema>;
export type Google3DObservation=z.infer<typeof Google3DObservationSchema>;
