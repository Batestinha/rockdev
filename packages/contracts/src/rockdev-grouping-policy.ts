import {z} from 'zod';
import {UuidSchema,IsoDateTimeSchema} from './common.js';

export const RockdevGroupingDistancesV1Schema=z.object({
  sectorMetres:z.number().int().min(1).max(10_000),
  areaMetres:z.number().int().min(1).max(100_000),
  regionMetres:z.number().int().min(1).max(500_000),
}).strict().superRefine((value,context)=>{
  if(value.areaMetres<value.sectorMetres)context.addIssue({code:z.ZodIssueCode.custom,path:['areaMetres'],message:'Area distance must be at least the Sector distance'});
  if(value.regionMetres<value.areaMetres)context.addIssue({code:z.ZodIssueCode.custom,path:['regionMetres'],message:'Region distance must be at least the Area distance'});
});
export type RockdevGroupingDistancesV1=z.infer<typeof RockdevGroupingDistancesV1Schema>;
export const RockdevGroupingPolicyV1Schema=z.object({
  schemaVersion:z.literal(1),revision:z.number().int().positive().safe(),
  distances:RockdevGroupingDistancesV1Schema,updatedAt:IsoDateTimeSchema,updatedBy:UuidSchema.nullable(),
}).strict();
export type RockdevGroupingPolicyV1=z.infer<typeof RockdevGroupingPolicyV1Schema>;
const ChangesSchema=z.object({created:z.number().int().nonnegative(),retired:z.number().int().nonnegative(),movedMembers:z.number().int().nonnegative()}).strict();
export const RockdevGroupingChangesV1Schema=z.object({SECTOR:ChangesSchema,AREA:ChangesSchema,REGION:ChangesSchema}).strict();
export type RockdevGroupingChangesV1=z.infer<typeof RockdevGroupingChangesV1Schema>;
export const RockdevGroupingPolicyPreviewRequestV1Schema=z.object({
  expectedRevision:z.number().int().positive().safe(),distances:RockdevGroupingDistancesV1Schema,
}).strict();
export const RockdevGroupingPolicyPreviewV1Schema=RockdevGroupingPolicyPreviewRequestV1Schema.extend({
  schemaVersion:z.literal(1),stateSha256:z.string().regex(/^[0-9a-f]{64}$/u),changes:RockdevGroupingChangesV1Schema,
}).strict();
export type RockdevGroupingPolicyPreviewV1=z.infer<typeof RockdevGroupingPolicyPreviewV1Schema>;
export const RockdevGroupingPolicyApplyRequestV1Schema=RockdevGroupingPolicyPreviewRequestV1Schema.extend({
  mutationId:UuidSchema,stateSha256:z.string().regex(/^[0-9a-f]{64}$/u),
}).strict();
export const RockdevGroupingPolicyApplyResponseV1Schema=z.object({
  schemaVersion:z.literal(1),mutationId:UuidSchema,policy:RockdevGroupingPolicyV1Schema,changes:RockdevGroupingChangesV1Schema,
}).strict();
