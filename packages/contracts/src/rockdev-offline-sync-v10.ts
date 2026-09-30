import {z} from 'zod';
import {UuidSchema,IsoDateTimeSchema} from './common.js';
import {RockdevOfflineOperationV9Schema,RockdevOfflineSyncBatchV9Schema,
  RockdevOfflineOperationReceiptV9Schema,RockdevOfflineSyncReceiptV9Schema} from './rockdev-offline-sync-v9.js';
import {ApproachCreateRequestSchema,ApproachIdentityPatchSchema,ApproachSegmentPatchSchema,ApproachPathPatchSchema,
  ApproachMembershipPatchSchema,ApproachRetireSchema,SectorApproachPreferencesSchema,ApproachMutationResponseSchema,
  RockdevParkingCreateRequestV2Schema,RockdevParkingUpdateRequestV2Schema,RockdevEntryCreateRequestV2Schema,
  RockdevEntryUpdateRequestV2Schema,RockdevAccessRetireRequestV2Schema} from './rockdev-access-v2.js';

export const ROCKDEV_OFFLINE_SYNC_V10_CONTRACT='topomare.rockdev.offline-sync.v10' as const;
const Common={operationId:UuidSchema,observedAt:IsoDateTimeSchema,dependsOn:z.array(UuidSchema).max(99).optional()};
const ApproachCommon={...Common,journalDependencies:z.array(z.object({batchId:UuidSchema,operationId:UuidSchema}).strict()).max(99).optional()};
const approachRequests={
  APPROACH_CREATE:ApproachCreateRequestSchema,
  APPROACH_IDENTITY:ApproachIdentityPatchSchema,
  APPROACH_SEGMENT:ApproachSegmentPatchSchema,
  APPROACH_PATH:ApproachPathPatchSchema,
  APPROACH_OWNERS:ApproachMembershipPatchSchema,
  APPROACH_RETIRE:ApproachRetireSchema,
  APPROACH_PREFERENCES:SectorApproachPreferencesSchema,
  APPROACH_PARKING_CREATE:RockdevParkingCreateRequestV2Schema,
  APPROACH_PARKING_UPDATE:RockdevParkingUpdateRequestV2Schema,
  APPROACH_ENTRY_CREATE:RockdevEntryCreateRequestV2Schema,
  APPROACH_ENTRY_UPDATE:RockdevEntryUpdateRequestV2Schema,
  APPROACH_ENDPOINT_RETIRE:RockdevAccessRetireRequestV2Schema,
} as const;
export const RockdevOfflineApproachOperationSchema=z.discriminatedUnion('kind',[
  ApproachCreateRequestSchema.innerType().omit({mutationId:true}).extend({...ApproachCommon,kind:z.literal('APPROACH_CREATE')}).strict(),
  ApproachIdentityPatchSchema.innerType().omit({mutationId:true}).extend({...ApproachCommon,kind:z.literal('APPROACH_IDENTITY'),approachId:UuidSchema}).strict(),
  ApproachSegmentPatchSchema.omit({mutationId:true}).extend({...ApproachCommon,kind:z.literal('APPROACH_SEGMENT'),approachId:UuidSchema,segmentId:UuidSchema}).strict(),
  ApproachPathPatchSchema.innerType().omit({mutationId:true}).extend({...ApproachCommon,kind:z.literal('APPROACH_PATH'),approachId:UuidSchema,pathId:UuidSchema}).strict(),
  ApproachMembershipPatchSchema.innerType().omit({mutationId:true}).extend({...ApproachCommon,kind:z.literal('APPROACH_OWNERS'),approachId:UuidSchema}).strict(),
  ApproachRetireSchema.omit({mutationId:true}).extend({...ApproachCommon,kind:z.literal('APPROACH_RETIRE'),approachId:UuidSchema}).strict(),
  SectorApproachPreferencesSchema.innerType().omit({mutationId:true}).extend({...ApproachCommon,kind:z.literal('APPROACH_PREFERENCES'),sectorId:UuidSchema}).strict(),
  RockdevParkingCreateRequestV2Schema.innerType().omit({mutationId:true}).extend({...ApproachCommon,kind:z.literal('APPROACH_PARKING_CREATE')}).strict(),
  RockdevParkingUpdateRequestV2Schema.innerType().omit({mutationId:true}).extend({...ApproachCommon,kind:z.literal('APPROACH_PARKING_UPDATE'),parkingId:UuidSchema}).strict(),
  RockdevEntryCreateRequestV2Schema.omit({mutationId:true}).extend({...ApproachCommon,kind:z.literal('APPROACH_ENTRY_CREATE')}).strict(),
  RockdevEntryUpdateRequestV2Schema.omit({mutationId:true}).extend({...ApproachCommon,kind:z.literal('APPROACH_ENTRY_UPDATE'),entryPointId:UuidSchema}).strict(),
  RockdevAccessRetireRequestV2Schema.omit({mutationId:true}).extend({...ApproachCommon,kind:z.literal('APPROACH_ENDPOINT_RETIRE'),
    endpointId:UuidSchema,endpointKind:z.enum(['PARKING','ENTRY_POINT'])}).strict(),
]);
export type RockdevOfflineApproachOperation=z.infer<typeof RockdevOfflineApproachOperationSchema>;
export function isRockdevOfflineApproachOperation(operation:{kind:string}):operation is RockdevOfflineApproachOperation{
  return Object.hasOwn(approachRequests,operation.kind);
}
export function rockdevOfflineApproachTarget(op:RockdevOfflineApproachOperation){
  return op.kind==='APPROACH_PREFERENCES'?{resourceKind:'PREFERENCES' as const,resourceId:op.sectorId}:
    op.kind==='APPROACH_SEGMENT'?{resourceKind:'SEGMENT' as const,resourceId:op.segmentId}:
    op.kind==='APPROACH_PATH'?{resourceKind:'PATH' as const,resourceId:op.pathId}:
    op.kind==='APPROACH_OWNERS'?{resourceKind:'OWNERS' as const,resourceId:op.approachId}:
    op.kind==='APPROACH_PARKING_CREATE'||op.kind==='APPROACH_PARKING_UPDATE'?{resourceKind:'PARKING' as const,resourceId:op.parkingId}:
    op.kind==='APPROACH_ENTRY_CREATE'||op.kind==='APPROACH_ENTRY_UPDATE'?{resourceKind:'ENTRY_POINT' as const,resourceId:op.entryPointId}:
    op.kind==='APPROACH_ENDPOINT_RETIRE'?{resourceKind:op.endpointKind,resourceId:op.endpointId}:
    {resourceKind:'APPROACH' as const,resourceId:op.approachId};
}
/** Use the same strict wire request for online mutation and original journal replay. */
export function rockdevOfflineApproachRequest(operation:RockdevOfflineApproachOperation){
  const {operationId,kind,dependsOn:_d,journalDependencies:_j,...fields}=operation;
  const extra=kind==='APPROACH_SEGMENT'?['approachId','segmentId']:kind==='APPROACH_PATH'?['approachId','pathId']:
    kind==='APPROACH_IDENTITY'||kind==='APPROACH_OWNERS'||kind==='APPROACH_RETIRE'?['approachId']:
    kind==='APPROACH_PREFERENCES'?['sectorId']:kind==='APPROACH_PARKING_UPDATE'?['parkingId']:
    kind==='APPROACH_ENTRY_UPDATE'?['entryPointId']:kind==='APPROACH_ENDPOINT_RETIRE'?['endpointId','endpointKind']:[];
  const request:Record<string,unknown>={...fields,mutationId:operationId};
  for(const key of extra)delete request[key];
  return approachRequests[kind].parse(request);
}
export const RockdevOfflineOperationV10Schema=z.union([RockdevOfflineOperationV9Schema,RockdevOfflineApproachOperationSchema]);
export type RockdevOfflineOperationV10=z.infer<typeof RockdevOfflineOperationV10Schema>;
export const RockdevOfflineSyncBatchV10Schema=z.object({schemaVersion:z.literal(10),
  contract:z.literal(ROCKDEV_OFFLINE_SYNC_V10_CONTRACT),batchId:UuidSchema,deviceId:UuidSchema,createdAt:IsoDateTimeSchema,
  operations:z.array(RockdevOfflineOperationV10Schema).min(1).max(100),
}).strict().superRefine((batch,ctx)=>{
  if(new TextEncoder().encode(JSON.stringify(batch)).length>1_900_000)
    ctx.addIssue({code:'custom',message:'This batch is too large to synchronize'});
  const seen=new Set<string>();
  for(const [index,operation] of batch.operations.entries()){
    if(seen.has(operation.operationId)||new Set(operation.dependsOn??[]).size!==(operation.dependsOn??[]).length||
      (operation.dependsOn??[]).some(id=>!seen.has(id)))
      ctx.addIssue({code:'custom',path:['operations',index],message:'Operation identities must be unique and depend only on earlier operations'});
    seen.add(operation.operationId);
    if(isRockdevOfflineApproachOperation(operation)){
      const references=operation.journalDependencies??[];
      if(new Set(references.map(r=>`${r.batchId}:${r.operationId}`)).size!==references.length||
        references.some(r=>r.batchId===batch.batchId||r.operationId===operation.operationId))
        ctx.addIssue({code:'custom',path:['operations',index],message:'Retained approach dependencies must be unique original operations in other batches'});
      try{rockdevOfflineApproachRequest(operation);}catch(error){
        if(error instanceof z.ZodError)for(const issue of error.issues)ctx.addIssue({...issue,path:['operations',index,...issue.path]});
        else throw error;
      }
    }
  }
  // Preserve all existing structural journal checks without widening v9. New
  // batches also permit textless topo drafts; their drawings stay unfinished.
  const legacy=batch.operations.filter(o=>!isRockdevOfflineApproachOperation(o));
  if(legacy.length){
    const ids=new Set(legacy.map(o=>o.operationId));
    const checked=RockdevOfflineSyncBatchV9Schema.safeParse({...batch,schemaVersion:9,
      contract:'topomare.rockdev.offline-sync.v9',operations:legacy.map(o=>({...o,
        ...(o.dependsOn?{dependsOn:o.dependsOn.filter(id=>ids.has(id))}:{}),
        ...(o.kind==='TOPO_MARKUP'&&!o.problem.description.trim()?{problem:{...o.problem,description:'Draft'}}:{}),
      }))});
    if(!checked.success)for(const issue of checked.error.issues)ctx.addIssue(issue);
  }
});
export type RockdevOfflineSyncBatchV10=z.infer<typeof RockdevOfflineSyncBatchV10Schema>;
export const RockdevOfflineOperationReceiptV10Schema=RockdevOfflineOperationReceiptV9Schema.innerType().innerType()
  .extend({approachMutation:ApproachMutationResponseSchema.optional()}).strict().superRefine((receipt,ctx)=>{
    const {approachMutation,...legacy}=receipt;
    const checked=RockdevOfflineOperationReceiptV9Schema.safeParse(legacy);
    if(!checked.success)for(const issue of checked.error.issues)ctx.addIssue(issue);
    if(approachMutation&&(receipt.status!=='APPLIED'||approachMutation.mutationId!==receipt.operationId||
      approachMutation.resourceId!==receipt.recordId))ctx.addIssue({code:'custom',message:'Approach receipt must bind its applied original operation and resource'});
  });
export type RockdevOfflineOperationReceiptV10=z.infer<typeof RockdevOfflineOperationReceiptV10Schema>;
export const RockdevOfflineSyncReceiptV10Schema=RockdevOfflineSyncReceiptV9Schema.innerType().extend({
  schemaVersion:z.literal(10),contract:z.literal(ROCKDEV_OFFLINE_SYNC_V10_CONTRACT),
  results:z.array(RockdevOfflineOperationReceiptV10Schema).min(1).max(100),
}).strict().superRefine((r,ctx)=>{
  const checked=RockdevOfflineSyncReceiptV9Schema.safeParse({...r,schemaVersion:9,contract:'topomare.rockdev.offline-sync.v9',
    results:r.results.map(({approachMutation:_a,...legacy})=>legacy)});
  if(!checked.success)for(const issue of checked.error.issues)ctx.addIssue(issue);
});
export type RockdevOfflineSyncReceiptV10=z.infer<typeof RockdevOfflineSyncReceiptV10Schema>;
export function parseRockdevRetainedFieldJournal(raw:unknown){
  return (raw as {schemaVersion?:unknown})?.schemaVersion===10?
    RockdevOfflineSyncBatchV10Schema.parse(raw):RockdevOfflineSyncBatchV9Schema.parse(raw);
}
