import {z} from 'zod';
import {UuidSchema,IsoDateTimeSchema} from './common.js';
import {RockdevOfflineWorkspaceManifestV14Schema} from './rockdev-offline-workspace-v14.js';
import {RockdevOfflineWorkspaceManifestV15Schema,type RockdevOfflineWorkspaceManifestV15} from './rockdev-offline-trails.js';
import {OfflineTrailContextSchema} from './rockdev-trails.js';
import {PathNetworkSectionSchema} from './path-network.js';
import {ClimbingRecordSchema} from './climbing-record.js';
export const RockdevUndrawnProblemSchema=z.object({problemId:UuidSchema,boulderId:UuidSchema.nullable(),containerPlaceId:UuidSchema.nullable(),
 name:z.string().max(240),description:z.string().max(10000),grade:z.string().max(120).nullable(),
 revision:z.number().int().positive().safe(),updatedAt:IsoDateTimeSchema,archived:z.boolean(),record:ClimbingRecordSchema.optional()}).strict();
export type RockdevUndrawnProblem=z.infer<typeof RockdevUndrawnProblemSchema>;
export type RockdevOfflineWorkspaceManifestV16=Omit<RockdevOfflineWorkspaceManifestV15,'schemaVersion'|'contract'>&{
 schemaVersion:16;contract:'topomare.rockdev.offline.v16';undrawnProblems:RockdevUndrawnProblem[];
};
export const RockdevOfflineWorkspaceManifestV16Schema:z.ZodType<RockdevOfflineWorkspaceManifestV16,z.ZodTypeDef,unknown>=RockdevOfflineWorkspaceManifestV14Schema.innerType().extend({
 schemaVersion:z.literal(16),contract:z.literal('topomare.rockdev.offline.v16'),trails:OfflineTrailContextSchema,
 pathNetwork:z.array(PathNetworkSectionSchema).max(256).optional(),undrawnProblems:z.array(RockdevUndrawnProblemSchema).max(50000),
}).strict().superRefine((workspace,ctx)=>{
 const {undrawnProblems,...base}=workspace,ids=new Set(undrawnProblems.map(p=>p.problemId));
 if(ids.size!==undrawnProblems.length||workspace.fieldProblems.some(p=>ids.has(p.problemId)))ctx.addIssue({code:'custom',message:'Problem identities must be unique'});
 const places=new Set(workspace.placeHierarchy.places.map(p=>p.placeId));
 if(undrawnProblems.some(p=>p.boulderId&&!places.has(p.boulderId)||p.containerPlaceId&&!places.has(p.containerPlaceId)))ctx.addIssue({code:'custom',message:'Saved problem parents must be in this workspace'});
 const seen=new Set<string>();
 for(const field of base.fieldRevisions){const key=`${field.recordKind}:${field.recordId}:${field.fieldKey}`;
  if(seen.has(key))ctx.addIssue({code:'custom',message:'Field revisions must be unique'});seen.add(key);
  if(field.recordKind==='PROBLEM'&&ids.has(field.recordId)&&!['PROBLEM_NAME','DESCRIPTION','GRADE_VALUE'].includes(field.fieldKey))ctx.addIssue({code:'custom',message:'Undrawn problem fields cannot assert drawing content'});}
 const checked=RockdevOfflineWorkspaceManifestV15Schema.safeParse({...base,schemaVersion:15,contract:'topomare.rockdev.offline.v15',
  fieldRevisions:base.fieldRevisions.filter(f=>f.recordKind!=='PROBLEM'||!ids.has(f.recordId))});
 if(!checked.success)for(const issue of checked.error.issues)ctx.addIssue(issue);
});
