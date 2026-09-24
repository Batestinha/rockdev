import {z} from 'zod';
import {UuidSchema,IsoDateTimeSchema} from './common.js';
export const PlacePromotionReadinessSchema=z.object({placeId:UuidSchema,ready:z.boolean(),
  blockers:z.array(z.object({code:z.string().max(100),message:z.string().max(1000)}).strict()).max(20),
  places:z.number().int().nonnegative(),photos:z.number().int().nonnegative(),verifiedTopos:z.number().int().nonnegative(),
  includedBoulders:z.number().int().nonnegative(),excludedBoulders:z.number().int().nonnegative(),
  changes:z.number().int().nonnegative(),checkedAt:IsoDateTimeSchema}).strict();
export const PlacePromotionHistorySchema=z.object({placeId:UuidSchema,truncated:z.boolean(),
  snapshots:z.array(z.object({snapshotId:UuidSchema,sealedAt:IsoDateTimeSchema,revision:z.number().int().positive(),
    visibility:z.enum(['PRIVATE','MEMBERS','PUBLIC']),places:z.number().int().nonnegative(),photos:z.number().int().nonnegative(),
    verifiedTopos:z.number().int().nonnegative(),canResume:z.boolean(),historical:z.boolean(),
    catalogProposalId:UuidSchema.nullable(),submittedAt:IsoDateTimeSchema.nullable()}).strict()).max(100)}).strict();
export type PlacePromotionReadiness=z.infer<typeof PlacePromotionReadinessSchema>;
export type PlacePromotionHistory=z.infer<typeof PlacePromotionHistorySchema>;
