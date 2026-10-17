import {z} from 'zod';
import {UuidSchema,Sha256Schema,IsoDateTimeSchema} from './common.js';
import {RockdevReviewedFactsV1Schema,RockdevDeliveryAuthorizationV1Schema,ApprovedDeliveryReceiptV2Schema} from './shared-rockdb/spatial-observations.js';
export const PrepareReviewedPlaceV1Schema=z.object({mutationId:UuidSchema,expectedAggregateRevision:z.number().int().positive(),
  visibility:z.enum(['PUBLIC','MEMBERS','PRIVATE']).default('PRIVATE'),withdraw:z.boolean().default(false),
  reason:z.string().trim().min(1).max(2000).nullable().default(null)}).strict()
  .refine(v=>!v.withdraw||v.reason!==null,'Explain a withdrawal');
export const ReviewedPlaceDraftV1Schema=z.object({schemaVersion:z.literal(1),contract:z.literal('rockdev.reviewed-place-draft.v1'),
  snapshotId:UuidSchema,placeId:UuidSchema,placeRevision:z.number().int().positive(),snapshotSha256:Sha256Schema,
  payloadSha256:Sha256Schema,payload:RockdevReviewedFactsV1Schema,preparedAt:IsoDateTimeSchema}).strict();
export const ApproveReviewedPlaceV1Schema=z.object({expectedPayloadSha256:Sha256Schema,authorization:RockdevDeliveryAuthorizationV1Schema}).strict();
export const ReviewedPlaceStatusV1Schema=z.object({schemaVersion:z.literal(1),contract:z.literal('rockdev.reviewed-place-status.v1'),
  placeId:UuidSchema,shared:z.boolean(),reviewedAt:IsoDateTimeSchema.nullable(),reviewedRevision:z.number().int().positive().nullable(),
  changedSinceReview:z.boolean(),delivery:z.enum(['UNSHARED','PENDING','DELIVERED','RETRYING']),
  lastError:z.string().nullable(),receipt:ApprovedDeliveryReceiptV2Schema.nullable()}).strict();
export type ReviewedPlaceDraftV1=z.infer<typeof ReviewedPlaceDraftV1Schema>;
export type ReviewedPlaceStatusV1=z.infer<typeof ReviewedPlaceStatusV1Schema>;
