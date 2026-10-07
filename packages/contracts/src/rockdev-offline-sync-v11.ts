import {z} from 'zod';
import {IsoDateTimeSchema,Sha256Schema,UuidSchema} from './common.js';
import {RockdevOfflineOperationV9Schema,RockdevOfflineOperationReceiptV9Schema,
  RockdevOfflineSyncBatchV9Schema,RockdevOfflineSyncReceiptV9Schema} from './rockdev-offline-sync-v9.js';
import {ApproachCreateRequestV3Schema,ApproachIdentityPatchV3Schema,ApproachMembershipPatchV3Schema,
  ApproachMutationResponseV3Schema,ApproachPathPatchV3Schema,ApproachRetireV3Schema,ApproachSegmentPatchV3Schema,
  RockdevParkingCreateRequestV3Schema,RockdevParkingRetireRequestV3Schema,RockdevParkingUpdateRequestV3Schema,
  SectorApproachPreferencesV3Schema} from './rockdev-access-v3.js';
import {RockdevOfflineSyncBatchV10Schema} from './rockdev-offline-sync-v10.js';

export const ROCKDEV_OFFLINE_SYNC_V11_CONTRACT='topomare.rockdev.offline-sync.v11' as const;
const LegacyRecoverySchema=z.object({batchId:UuidSchema,operationId:UuidSchema,operationSha256:Sha256Schema,
  revisionKey:Sha256Schema}).strict();
const Common={operationId:UuidSchema,observedAt:IsoDateTimeSchema,dependsOn:z.array(UuidSchema).max(99).optional(),
  journalDependencies:z.array(z.object({batchId:UuidSchema,operationId:UuidSchema}).strict()).max(99).optional(),
  legacyRecoveryOf:LegacyRecoverySchema.optional()};
const requests={APPROACH_CREATE:ApproachCreateRequestV3Schema,APPROACH_IDENTITY:ApproachIdentityPatchV3Schema,
  APPROACH_SEGMENT:ApproachSegmentPatchV3Schema,APPROACH_PATH:ApproachPathPatchV3Schema,
  APPROACH_OWNERS:ApproachMembershipPatchV3Schema,APPROACH_RETIRE:ApproachRetireV3Schema,
  APPROACH_PREFERENCES:SectorApproachPreferencesV3Schema,APPROACH_PARKING_CREATE:RockdevParkingCreateRequestV3Schema,
  APPROACH_PARKING_UPDATE:RockdevParkingUpdateRequestV3Schema,APPROACH_PARKING_RETIRE:RockdevParkingRetireRequestV3Schema} as const;
export const RockdevOfflineApproachOperationV11Schema=z.discriminatedUnion('kind',[
  ApproachCreateRequestV3Schema.innerType().omit({mutationId:true}).extend({...Common,kind:z.literal('APPROACH_CREATE')}).strict(),
  ApproachIdentityPatchV3Schema.innerType().omit({mutationId:true}).extend({...Common,kind:z.literal('APPROACH_IDENTITY'),approachId:UuidSchema}).strict(),
  ApproachSegmentPatchV3Schema.omit({mutationId:true}).extend({...Common,kind:z.literal('APPROACH_SEGMENT'),approachId:UuidSchema,segmentId:UuidSchema}).strict(),
  ApproachPathPatchV3Schema.innerType().omit({mutationId:true}).extend({...Common,kind:z.literal('APPROACH_PATH'),approachId:UuidSchema,pathId:UuidSchema}).strict(),
  ApproachMembershipPatchV3Schema.omit({mutationId:true}).extend({...Common,kind:z.literal('APPROACH_OWNERS'),approachId:UuidSchema}).strict(),
  ApproachRetireV3Schema.omit({mutationId:true}).extend({...Common,kind:z.literal('APPROACH_RETIRE'),approachId:UuidSchema}).strict(),
  SectorApproachPreferencesV3Schema.innerType().omit({mutationId:true}).extend({...Common,kind:z.literal('APPROACH_PREFERENCES'),sectorId:UuidSchema}).strict(),
  RockdevParkingCreateRequestV3Schema.innerType().omit({mutationId:true}).extend({...Common,kind:z.literal('APPROACH_PARKING_CREATE')}).strict(),
  RockdevParkingUpdateRequestV3Schema.innerType().omit({mutationId:true}).extend({...Common,kind:z.literal('APPROACH_PARKING_UPDATE'),parkingId:UuidSchema}).strict(),
  RockdevParkingRetireRequestV3Schema.omit({mutationId:true}).extend({...Common,kind:z.literal('APPROACH_PARKING_RETIRE'),parkingId:UuidSchema}).strict(),
]);
export type RockdevOfflineApproachOperationV11=z.infer<typeof RockdevOfflineApproachOperationV11Schema>;
export const isRockdevOfflineApproachOperationV11=(operation:{kind:string}):operation is RockdevOfflineApproachOperationV11=>Object.hasOwn(requests,operation.kind);
export function rockdevOfflineApproachTargetV11(operation:RockdevOfflineApproachOperationV11){
  return operation.kind==='APPROACH_PREFERENCES'?{resourceKind:'PREFERENCES' as const,resourceId:operation.sectorId}:
    operation.kind==='APPROACH_SEGMENT'?{resourceKind:'SEGMENT' as const,resourceId:operation.segmentId}:
    operation.kind==='APPROACH_PATH'?{resourceKind:'PATH' as const,resourceId:operation.pathId}:
    operation.kind==='APPROACH_OWNERS'?{resourceKind:'OWNERS' as const,resourceId:operation.approachId}:
    operation.kind==='APPROACH_PARKING_CREATE'||operation.kind==='APPROACH_PARKING_UPDATE'||operation.kind==='APPROACH_PARKING_RETIRE'?
      {resourceKind:'PARKING' as const,resourceId:operation.parkingId}:{resourceKind:'APPROACH' as const,resourceId:operation.approachId};
}
export function rockdevOfflineApproachRequestV11(operation:RockdevOfflineApproachOperationV11){
  const {operationId,kind,dependsOn:_depends,journalDependencies:_journal,legacyRecoveryOf:_legacy,...fields}=operation;
  const extra=kind==='APPROACH_SEGMENT'?['approachId','segmentId']:kind==='APPROACH_PATH'?['approachId','pathId']:
    kind==='APPROACH_IDENTITY'||kind==='APPROACH_OWNERS'||kind==='APPROACH_RETIRE'?['approachId']:
    kind==='APPROACH_PREFERENCES'?['sectorId']:kind==='APPROACH_PARKING_UPDATE'||kind==='APPROACH_PARKING_RETIRE'?['parkingId']:[];
  const request:Record<string,unknown>={...fields,mutationId:operationId};for(const key of extra)delete request[key];
  return requests[kind].parse(request);
}
export const RockdevOfflineOperationV11Schema=z.union([RockdevOfflineOperationV9Schema,RockdevOfflineApproachOperationV11Schema]);
export type RockdevOfflineOperationV11=z.infer<typeof RockdevOfflineOperationV11Schema>;
export const RockdevOfflineSyncBatchV11Schema=z.object({schemaVersion:z.literal(11),contract:z.literal(ROCKDEV_OFFLINE_SYNC_V11_CONTRACT),
  batchId:UuidSchema,deviceId:UuidSchema,createdAt:IsoDateTimeSchema,operations:z.array(RockdevOfflineOperationV11Schema).min(1).max(100),
}).strict().superRefine((batch,ctx)=>{
  if(new TextEncoder().encode(JSON.stringify(batch)).length>1_900_000)ctx.addIssue({code:'custom',message:'This batch is too large to synchronize'});
  const seen=new Set<string>();
  for(const [index,operation] of batch.operations.entries()){
    if(seen.has(operation.operationId)||new Set(operation.dependsOn??[]).size!==(operation.dependsOn??[]).length||
      (operation.dependsOn??[]).some(id=>!seen.has(id)))ctx.addIssue({code:'custom',path:['operations',index],
        message:'Operation identities must be unique and depend only on earlier operations'});
    seen.add(operation.operationId);
    if(isRockdevOfflineApproachOperationV11(operation)){
      const references=operation.journalDependencies??[];
      if(new Set(references.map(reference=>`${reference.batchId}:${reference.operationId}`)).size!==references.length||
        references.some(reference=>reference.batchId===batch.batchId||reference.operationId===operation.operationId))
        ctx.addIssue({code:'custom',path:['operations',index],message:'Retained approach dependencies must name unique earlier batches'});
      if(operation.legacyRecoveryOf&&(operation.legacyRecoveryOf.batchId===batch.batchId||
        operation.legacyRecoveryOf.operationId===operation.operationId))
        ctx.addIssue({code:'custom',path:['operations',index,'legacyRecoveryOf'],message:'Legacy recovery must identify another original operation'});
      const checked=(()=>{try{rockdevOfflineApproachRequestV11(operation);return undefined;}catch(error){return error;}})();
      if(checked instanceof z.ZodError)for(const issue of checked.issues)ctx.addIssue({...issue,path:['operations',index,...issue.path]});
    }
  }
  const legacy=batch.operations.filter(operation=>!isRockdevOfflineApproachOperationV11(operation));
  if(legacy.length){const ids=new Set(legacy.map(operation=>operation.operationId));
    const checked=RockdevOfflineSyncBatchV9Schema.safeParse({...batch,schemaVersion:9,contract:'topomare.rockdev.offline-sync.v9',
      operations:legacy.map(operation=>({...operation,...operation.dependsOn?{dependsOn:operation.dependsOn.filter(id=>ids.has(id))}:{},
        ...(operation.kind==='TOPO_MARKUP'&&!operation.problem.description.trim()?{problem:{...operation.problem,description:'Draft'}}:{})}))});
    if(!checked.success)for(const issue of checked.error.issues)ctx.addIssue(issue);}
});
export type RockdevOfflineSyncBatchV11=z.infer<typeof RockdevOfflineSyncBatchV11Schema>;
export const RockdevOfflineOperationReceiptV11Schema=RockdevOfflineOperationReceiptV9Schema.innerType().innerType()
  .extend({approachMutation:ApproachMutationResponseV3Schema.optional()}).strict().superRefine((receipt,ctx)=>{
    const {approachMutation,...legacy}=receipt,checked=RockdevOfflineOperationReceiptV9Schema.safeParse(legacy);
    if(!checked.success)for(const issue of checked.error.issues)ctx.addIssue(issue);
    if(approachMutation&&(receipt.status!=='APPLIED'||approachMutation.mutationId!==receipt.operationId||approachMutation.resourceId!==receipt.recordId))
      ctx.addIssue({code:'custom',message:'Access receipt must bind its applied original operation and resource'});
  });
export type RockdevOfflineOperationReceiptV11=z.infer<typeof RockdevOfflineOperationReceiptV11Schema>;
export const RockdevOfflineSyncReceiptV11Schema=RockdevOfflineSyncReceiptV9Schema.innerType().extend({schemaVersion:z.literal(11),
  contract:z.literal(ROCKDEV_OFFLINE_SYNC_V11_CONTRACT),results:z.array(RockdevOfflineOperationReceiptV11Schema).min(1).max(100),
}).strict().superRefine((receipt,ctx)=>{const checked=RockdevOfflineSyncReceiptV9Schema.safeParse({...receipt,schemaVersion:9,
  contract:'topomare.rockdev.offline-sync.v9',results:receipt.results.map(({approachMutation:_mutation,...legacy})=>legacy)});
  if(!checked.success)for(const issue of checked.error.issues)ctx.addIssue(issue);});
export type RockdevOfflineSyncReceiptV11=z.infer<typeof RockdevOfflineSyncReceiptV11Schema>;
export function parseRockdevRetainedFieldJournalV11(raw:unknown){const version=(raw as {schemaVersion?:unknown})?.schemaVersion;
  return version===11?RockdevOfflineSyncBatchV11Schema.parse(raw):version===10?RockdevOfflineSyncBatchV10Schema.parse(raw):RockdevOfflineSyncBatchV9Schema.parse(raw);}
