import {z} from 'zod';
import {IsoDateTimeSchema,UuidSchema} from './common.js';
import {OfflineTrailContextSchema,TrailCreateRequestSchema,TrailUpdateRequestSchema,TrailRetireRequestSchema,
  TrailMutationResponseSchema,TrailRecordSchema,type OfflineTrailContext} from './rockdev-trails.js';
import {RockdevOfflineWorkspaceManifestV14Schema,type RockdevOfflineWorkspaceManifestV14} from './rockdev-offline-workspace-v14.js';
import {PathNetworkSectionSchema,type PathNetworkSection} from './path-network.js';
import {RockdevOfflineOperationReceiptV9Schema,RockdevOfflineSyncReceiptV9Schema} from './rockdev-offline-sync-v9.js';

export const ROCKDEV_WORKSPACE_V15_CONTRACT='topomare.rockdev.offline.v15' as const;
export type RockdevOfflineWorkspaceManifestV15=Omit<RockdevOfflineWorkspaceManifestV14,'schemaVersion'|'contract'>&{
 schemaVersion:15;contract:typeof ROCKDEV_WORKSPACE_V15_CONTRACT;trails:OfflineTrailContext;pathNetwork?:PathNetworkSection[]|undefined;
};
// Bound the public declaration to the transport type. Expanding the complete
// historical Zod shape here makes every editor import instantiate megabytes of
// nested schema generics without adding any validation.
export const RockdevOfflineWorkspaceManifestV15Schema:z.ZodType<RockdevOfflineWorkspaceManifestV15,z.ZodTypeDef,unknown>=RockdevOfflineWorkspaceManifestV14Schema.innerType().extend({
  schemaVersion:z.literal(15),contract:z.literal(ROCKDEV_WORKSPACE_V15_CONTRACT),trails:OfflineTrailContextSchema,
  pathNetwork:z.array(PathNetworkSectionSchema).max(256).optional(),
}).strict().superRefine((workspace,ctx)=>{
  const {trails:_trails,pathNetwork:_network,...base}=workspace,checked=RockdevOfflineWorkspaceManifestV14Schema.safeParse({...base,
    schemaVersion:14,contract:'topomare.rockdev.offline.v14'});
  if(!checked.success)for(const issue of checked.error.issues)ctx.addIssue(issue);
});
const Common={operationId:UuidSchema,observedAt:IsoDateTimeSchema,dependsOn:z.array(UuidSchema).max(99).optional(),
  journalDependencies:z.array(z.object({batchId:UuidSchema,operationId:UuidSchema}).strict()).max(99).optional()};
export const RockdevOfflineTrailOperationSchema=z.discriminatedUnion('kind',[
  TrailCreateRequestSchema.omit({mutationId:true}).extend({...Common,kind:z.literal('TRAIL_CREATE')}).strict(),
  TrailUpdateRequestSchema.omit({mutationId:true}).extend({...Common,kind:z.literal('TRAIL_UPDATE'),trailId:UuidSchema,base:TrailRecordSchema}).strict(),
  TrailRetireRequestSchema.omit({mutationId:true}).extend({...Common,kind:z.literal('TRAIL_RETIRE'),trailId:UuidSchema,base:TrailRecordSchema}).strict(),
]);
export type RockdevOfflineTrailOperation=z.infer<typeof RockdevOfflineTrailOperationSchema>;
export function trailOperationRequest(operation:RockdevOfflineTrailOperation){
  const {kind,operationId,dependsOn:_depends,journalDependencies:_journal,trailId,...fields}=operation;
  const request:Record<string,unknown>={...fields,mutationId:operationId};delete request.base;
  return kind==='TRAIL_CREATE'?TrailCreateRequestSchema.parse({...request,trailId}):kind==='TRAIL_UPDATE'?
    TrailUpdateRequestSchema.parse(request):TrailRetireRequestSchema.parse(request);
}
export const ROCKDEV_OFFLINE_SYNC_V12_CONTRACT='topomare.rockdev.offline-sync.v12' as const;
// Trail journals have their own envelope. Existing approach and field journals
// continue to use their original contracts and byte-for-byte request identities.
export const RockdevOfflineSyncBatchV12Schema=z.object({schemaVersion:z.literal(12),contract:z.literal(ROCKDEV_OFFLINE_SYNC_V12_CONTRACT),
  batchId:UuidSchema,deviceId:UuidSchema,createdAt:IsoDateTimeSchema,operations:z.array(RockdevOfflineTrailOperationSchema).min(1).max(100),
}).strict().superRefine((batch,ctx)=>{
  if(new TextEncoder().encode(JSON.stringify(batch)).length>1_900_000)ctx.addIssue({code:'custom',message:'Save fewer trail changes together'});
  const seen=new Set<string>();
  for(const operation of batch.operations){const refs=operation.journalDependencies??[],depends=operation.dependsOn??[];
    if(seen.has(operation.operationId)||new Set(depends).size!==depends.length||depends.some(id=>!seen.has(id))||
      new Set(refs.map(ref=>`${ref.batchId}:${ref.operationId}`)).size!==refs.length||refs.some(ref=>ref.batchId===batch.batchId||ref.operationId===operation.operationId))
      ctx.addIssue({code:'custom',message:'Trail operations must have unique identities and depend on earlier work'});
    seen.add(operation.operationId);
    if(operation.kind!=='TRAIL_CREATE'&&(operation.base.trailId!==operation.trailId||operation.base.revision!==operation.expectedRevision))
      ctx.addIssue({code:'custom',message:'A trail edit must retain the exact original trail revision'});
  }
});
export type RockdevOfflineSyncBatchV12=z.infer<typeof RockdevOfflineSyncBatchV12Schema>;
export const RockdevOfflineOperationReceiptV12Schema=RockdevOfflineOperationReceiptV9Schema.innerType().innerType()
  .extend({trailMutation:TrailMutationResponseSchema.optional()}).strict().superRefine((receipt,ctx)=>{
    const {trailMutation,...base}=receipt,checked=RockdevOfflineOperationReceiptV9Schema.safeParse(base);
    if(!checked.success)for(const issue of checked.error.issues)ctx.addIssue(issue);
    if(trailMutation&&(receipt.status!=='APPLIED'||trailMutation.mutationId!==receipt.operationId||trailMutation.record.trailId!==receipt.recordId))
      ctx.addIssue({code:'custom',message:'A trail receipt must bind its original operation and record'});
  });
export const RockdevOfflineSyncReceiptV12Schema=RockdevOfflineSyncReceiptV9Schema.innerType().extend({schemaVersion:z.literal(12),
  contract:z.literal(ROCKDEV_OFFLINE_SYNC_V12_CONTRACT),results:z.array(RockdevOfflineOperationReceiptV12Schema).min(1).max(100),
}).strict().superRefine((receipt,ctx)=>{const checked=RockdevOfflineSyncReceiptV9Schema.safeParse({...receipt,schemaVersion:9,
  contract:'topomare.rockdev.offline-sync.v9',results:receipt.results.map(({trailMutation:_trail,...base})=>base)});
  if(!checked.success)for(const issue of checked.error.issues)ctx.addIssue(issue);});
export type RockdevOfflineOperationReceiptV12=z.infer<typeof RockdevOfflineOperationReceiptV12Schema>;
export type RockdevOfflineSyncReceiptV12=z.infer<typeof RockdevOfflineSyncReceiptV12Schema>;
