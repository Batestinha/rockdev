import {z} from 'zod';
import {IsoDateTimeSchema,UuidSchema} from './common.js';
import {ClimbingRecordSchema,type ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import {ClimbingCommandBatchSchema,type ClimbingCommandBatch} from '@topomare/rockexplorer/climbing/record-state';
import type {RockdevOfflinePermitPermissionV1Schema} from './rockdev-offline-permit.js';

/** Cliffs, routes and pitches saved for offline use. The owner authorizes the
 * read with the account's own credential; nothing here is a second copy that
 * other applications read. */
export const ROCKDEV_OFFLINE_ROPED_CLIMBS_V1_CONTRACT='rockdev.offline-roped-climbs.v1' as const;
const ROPED_KINDS:ReadonlySet<string>=new Set(['CLIFF','ROUTE','PITCH']);
export const RockdevOfflineRopedEntrySchema=z.object({record:ClimbingRecordSchema,updatedAt:IsoDateTimeSchema}).strict();
export type RockdevOfflineRopedEntry=z.infer<typeof RockdevOfflineRopedEntrySchema>;
export const RockdevOfflineRopedClimbsV1Schema=z.object({schemaVersion:z.literal(1),contract:z.literal(ROCKDEV_OFFLINE_ROPED_CLIMBS_V1_CONTRACT),
  revision:z.string().min(1).max(200),records:z.array(RockdevOfflineRopedEntrySchema).max(50_000),
  segments:z.array(ClimbingRecordSchema).max(50_000)}).strict().superRefine((value,ctx)=>{
  const ids=new Set<string>();
  for(const {record} of value.records){
    if(!ROPED_KINDS.has(record.kind))ctx.addIssue({code:'custom',message:'Saved roped climbing holds only cliffs, routes and pitches'});
    if(ids.has(record.id))ctx.addIssue({code:'custom',message:'Saved roped records must be unique'});ids.add(record.id);
  }
  if(value.segments.some(record=>record.kind!=='PATH_SEGMENT'))ctx.addIssue({code:'custom',message:'Saved walking segments must be path segments'});
});
export type RockdevOfflineRopedClimbsV1=z.infer<typeof RockdevOfflineRopedClimbsV1Schema>;

/** The capture kind follows what the batch creates. Each kind maps onto the
 * existing Platform permissions the owner checks for the same batch online. */
export const RockdevOfflineRopedCaptureSchema=z.enum(['rockdev.cliff.add','rockdev.route.add','rockdev.roped.edit']);
export type RockdevOfflineRopedCapture=z.infer<typeof RockdevOfflineRopedCaptureSchema>;
export function ropedCapture(batch:ClimbingCommandBatch):RockdevOfflineRopedCapture{
  const created=batch.commands.flatMap(command=>command.operation==='CREATE'?[command.record.kind]:[]);
  return created.includes('CLIFF')?'rockdev.cliff.add':created.length?'rockdev.route.add':'rockdev.roped.edit';
}
type Permission=z.infer<typeof RockdevOfflinePermitPermissionV1Schema>;
const climb=(kind:string)=>kind==='ROUTE'||kind==='PITCH';
/** Mirrors the owner's create and edit policy so a device never queues work
 * its permit could not have done online. The owner still decides at sync. */
export function ropedCapturePermissions(batch:ClimbingCommandBatch,bases:readonly ClimbingRecord[]):Permission[]{
  const required=new Set<Permission>(['rockdev.view']);
  for(const command of batch.commands){
    if(command.operation==='CREATE'){const record=command.record;
      required.add(climb(record.kind)?'rockdev.topo.draw':'rockdev.location.create');
      if(record.visibility!=='PRIVATE')required.add('rockdev.curate');
      if(record.stage!=='POTENTIAL_UNVISITED'&&!(climb(record.kind)&&record.stage==='DEVELOPMENT_STARTED'))required.add('rockdev.location.transition');
    }else if(command.operation==='EDIT'){
      if(!bases.some(base=>base.id===command.id))throw Error('An offline roped edit needs its saved record');
      for(const field of new Set([...Object.keys(command.edit.patch),...command.edit.reset]))
        required.add(field==='stage'?'rockdev.location.transition':'rockdev.curate');
    }else throw Error('Only roped creates and edits can be saved offline');
  }
  return [...required].sort();
}

/** Declared, not inferred: the owner's command batch type is too large for declaration emit (TS7056). */
export type RockdevOfflineRopedOperation={operationId:string;kind:'ROPED_BATCH';capture:RockdevOfflineRopedCapture;observedAt:string;
  batch:ClimbingCommandBatch;bases:ClimbingRecord[]};
export const RockdevOfflineRopedOperationSchema:z.ZodType<RockdevOfflineRopedOperation,z.ZodTypeDef,unknown>=z.object({operationId:UuidSchema,kind:z.literal('ROPED_BATCH'),
  capture:RockdevOfflineRopedCaptureSchema,observedAt:IsoDateTimeSchema,batch:ClimbingCommandBatchSchema,
  bases:z.array(ClimbingRecordSchema).max(101)}).strict().superRefine((operation,ctx)=>{
  // The owner's mutation identity is the offline operation identity: a resend
  // of the saved batch is replayed by the owner, never applied twice.
  if(operation.batch.mutationId!==operation.operationId)ctx.addIssue({code:'custom',message:'The operation must keep its roped batch identity'});
  const bases=new Map(operation.bases.map(base=>[base.id,base]));
  if(bases.size!==operation.bases.length)ctx.addIssue({code:'custom',message:'Saved bases must be unique'});
  for(const command of operation.batch.commands){
    if(command.operation==='CREATE'){if(!ROPED_KINDS.has(command.record.kind))ctx.addIssue({code:'custom',message:'Only cliffs, routes and pitches are created offline'});}
    else if(command.operation==='EDIT'){const base=bases.get(command.id);
      if(!base||!ROPED_KINDS.has(base.kind)||base.revision!==command.edit.expectedRevision)
        ctx.addIssue({code:'custom',message:'An offline roped edit must retain the exact saved revision'});}
    else ctx.addIssue({code:'custom',message:'Only roped creates and edits can be saved offline'});
  }
  if(operation.bases.some(base=>!operation.batch.commands.some(command=>command.operation==='EDIT'&&command.id===base.id)))
    ctx.addIssue({code:'custom',message:'Every saved base belongs to an edit'});
  if(ropedCapture(operation.batch)!==operation.capture)ctx.addIssue({code:'custom',message:'The capture kind must match the saved batch'});
});

export const ROCKDEV_OFFLINE_SYNC_V13_CONTRACT='topomare.rockdev.offline-sync.v13' as const;
export const RockdevOfflineSyncBatchV13Schema=z.object({schemaVersion:z.literal(13),contract:z.literal(ROCKDEV_OFFLINE_SYNC_V13_CONTRACT),
  batchId:UuidSchema,deviceId:UuidSchema,createdAt:IsoDateTimeSchema,operations:z.array(RockdevOfflineRopedOperationSchema).length(1),
}).strict().superRefine((batch,ctx)=>{
  if(new TextEncoder().encode(JSON.stringify(batch)).length>1_900_000)ctx.addIssue({code:'custom',message:'Save fewer roped changes together'});
});
export type RockdevOfflineSyncBatchV13=z.infer<typeof RockdevOfflineSyncBatchV13Schema>;
/** The device records the owner's answer to the replayed batch. */
export const RockdevOfflineRopedResultV13Schema=z.object({operationId:UuidSchema,status:z.enum(['APPLIED','STALE','REVOKED','REJECTED']),
  reason:z.string().min(1).max(200).optional(),records:z.array(ClimbingRecordSchema).max(101).optional(),
  draftValue:z.unknown().optional(),currentValue:z.unknown().optional()}).strict()
  .refine(result=>(result.status==='APPLIED')===(result.records!==undefined),'Only an applied result carries the saved records');
export const RockdevOfflineSyncReceiptV13Schema=z.object({schemaVersion:z.literal(13),contract:z.literal(ROCKDEV_OFFLINE_SYNC_V13_CONTRACT),
  batchId:UuidSchema,acceptedAt:IsoDateTimeSchema,replayed:z.boolean(),stage:z.enum(['COMMITTED','NEEDS_REVIEW']),
  results:z.array(RockdevOfflineRopedResultV13Schema).length(1)}).strict()
  .refine(receipt=>(receipt.stage==='COMMITTED')===receipt.results.every(result=>result.status==='APPLIED'),'The stage must follow the result');
export type RockdevOfflineSyncReceiptV13=z.infer<typeof RockdevOfflineSyncReceiptV13Schema>;
