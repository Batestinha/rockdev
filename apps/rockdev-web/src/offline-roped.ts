import {readRetiredDevelopmentStages} from '@topomare/rockexplorer/climbing/retired-stage';
import {z} from 'zod';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {ClimbingExplorerIndex,type ClimbingExplorerItem} from '@topomare/rockexplorer/climbing/explorer';
import {ClimbingRecordSchema,type ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import {RockdevOfflineRopedClimbsV1Schema,RockdevOfflineSyncReceiptV13Schema,ROCKDEV_OFFLINE_SYNC_V13_CONTRACT,
  type RockdevOfflineRopedClimbsV1,type RockdevOfflineSyncReceiptV13} from '@topomare/rockdev-contracts';
import type {RockdevOfflineQueueEntry,RockdevStoredRopedBatch} from './offline-storage.js';

/** ON_DEVICE: saved here, not yet sent. NEEDS_REVIEW: Rockexplorer refused the
 * saved change; the original stays on the device for comparison. */
export type RopedLocalStatus='SAVED'|'ON_DEVICE'|'NEEDS_REVIEW';
export type RopedOfflineView={
  records:ReadonlyMap<string,{record:ClimbingRecord;status:RopedLocalStatus}>;
  page(query:Record<string,string|number>):{items:ClimbingExplorerItem[]};
  segments:ClimbingExplorerItem[];savedAt:string|null;
};
type SavedPlace={record?:unknown;updatedAt?:unknown};

export async function loadOfflineRopedClimbs(signal?:AbortSignal):Promise<RockdevOfflineRopedClimbsV1>{
  const response=await apiRequest('/v1/rockdev/climbing/offline-roped',{cache:'no-store',redirect:'error',...(signal?{signal}:{})});
  if(!response.ok){await response.body?.cancel();throw Error(`Could not save routes for offline use (${response.status}).`);}
  return RockdevOfflineRopedClimbsV1Schema.parse(await response.json());
}

const commandIds=(batch:RockdevStoredRopedBatch)=>batch.operations[0]!.batch.commands.map(command=>command.operation==='CREATE'?command.record.id:command.id);
/** The saved owner snapshot with this account's queued roped journals laid
 * over it in device order. A refused journal is shown, never applied. */
export function ropedOfflineView(places:readonly SavedPlace[],saved:(RockdevOfflineRopedClimbsV1&{savedAt:string})|undefined,
  entries:readonly RockdevOfflineQueueEntry[],accountId:string):RopedOfflineView{
  const records=new Map<string,{record:ClimbingRecord;updatedAt:string;status:RopedLocalStatus}>(
    (saved?.records??[]).map(({record,updatedAt})=>[record.id,{record,updatedAt,status:'SAVED' as const}]));
  for(const entry of entries){
    const batch=entry.batch;if(batch.schemaVersion!==13||batch.accountId!==accountId)continue;
    const operation=readRetiredDevelopmentStages(batch.operations[0]) as typeof batch.operations[0],receipt=entry.receipt&&'schemaVersion' in entry.receipt&&entry.receipt.schemaVersion===13?entry.receipt:undefined;
    const result=receipt?.results[0];
    if(result?.status==='APPLIED'){
      for(const record of result.records??[]){const known=records.get(record.id);
        if(!known||known.record.revision<=record.revision)records.set(record.id,{record,updatedAt:receipt!.acceptedAt,status:'SAVED'});}
      continue;
    }
    for(const command of operation.batch.commands){
      const status:RopedLocalStatus=result?'NEEDS_REVIEW':'ON_DEVICE';
      if(command.operation==='CREATE'){if(!records.has(command.record.id)||status==='ON_DEVICE')records.set(command.record.id,{record:command.record,updatedAt:batch.createdAt,status});continue;}
      if(command.operation!=='EDIT')continue;
      const known=records.get(command.id)??(()=>{const base=operation.bases.find(b=>b.id===command.id);return base?{record:base,updatedAt:batch.createdAt,status}:undefined;})();
      if(!known)continue;
      // Reset fields need the owner's source values; offline they keep the saved value.
      records.set(command.id,{record:status==='ON_DEVICE'?{...known.record,...command.edit.patch} as ClimbingRecord:known.record,updatedAt:known.updatedAt,status});
    }
  }
  const byId=new Map<string,{record:ClimbingRecord;updatedAt:string}>();
  for(const place of places){const parsed=ClimbingRecordSchema.safeParse(readRetiredDevelopmentStages(place.record));
    if(parsed.success&&typeof place.updatedAt==='string')byId.set(parsed.data.id,{record:parsed.data,updatedAt:place.updatedAt});}
  const segments=(saved?.segments??[]).map(record=>({record,updatedAt:saved!.savedAt}));
  // The explorer needs a closed graph: the climbs, their segments and the
  // ancestors that hold them, nothing else of the national workspace.
  const graph=new Map<string,{record:ClimbingRecord;updatedAt:string}>();
  const add=(entry:{record:ClimbingRecord;updatedAt:string})=>{
    const chain:{record:ClimbingRecord;updatedAt:string}[]=[];let current:typeof entry|undefined=entry;
    for(let depth=0;current&&depth<40;depth++){chain.push(current);
      const parentId:string|null=current.record.parentId;if(!parentId)break;
      current=graph.get(parentId)??records.get(parentId)??byId.get(parentId);
      if(!current)return;}
    for(const item of chain)graph.set(item.record.id,item);
  };
  for(const entry of [...records.values(),...segments])add(entry);
  const index=new ClimbingExplorerIndex([...graph.values()].map(({record,updatedAt})=>({record,updatedAt})),new Map(),'offline:'+(saved?.revision??'none'));
  return {records,savedAt:saved?.savedAt??null,
    page:query=>{try{return index.page(query);}catch{return {items:[]};}},
    segments:segments.flatMap(({record})=>{const item=graph.has(record.id)?index.item(record.id):null;return item?[item]:[];})};
}

const OwnerReceiptSchema=z.object({records:z.array(ClimbingRecordSchema),sequence:z.string(),replayed:z.boolean()}).strict();
/** Replays the saved owner batch unchanged. The owner keeps one result per
 * mutation identity, so a resend after a lost answer returns that result. A
 * thrown error leaves the journal waiting; a receipt ends it. */
export async function submitOfflineRopedBatch(batch:RockdevStoredRopedBatch,signal?:AbortSignal):Promise<RockdevOfflineSyncReceiptV13>{
  const operation=batch.operations[0]!,acceptedAt=new Date().toISOString();
  const response=await apiRequest('/v1/rockdev/climbing/commands',{method:'POST',cache:'no-store',redirect:'error',
    headers:{'content-type':'application/json'},body:JSON.stringify(operation.batch),...(signal?{signal}:{})});
  const receipt=(status:'APPLIED'|'STALE'|'REVOKED'|'REJECTED',extra:{reason?:string;records?:ClimbingRecord[];replayed?:boolean})=>
    RockdevOfflineSyncReceiptV13Schema.parse({schemaVersion:13,contract:ROCKDEV_OFFLINE_SYNC_V13_CONTRACT,batchId:batch.batchId,acceptedAt,
      replayed:extra.replayed??false,stage:status==='APPLIED'?'COMMITTED':'NEEDS_REVIEW',
      results:[{operationId:operation.operationId,status,...(extra.reason?{reason:extra.reason}:{}),...(extra.records?{records:extra.records}:{})}]});
  if(response.ok){const owner=OwnerReceiptSchema.parse(await response.json()),ids=new Set(commandIds(batch));
    if(owner.records.length!==ids.size||owner.records.some(record=>!ids.has(record.id)))throw Error('The saved roped receipt does not match its batch.');
    return receipt('APPLIED',{records:owner.records,replayed:owner.replayed});}
  const body=await response.json().catch(()=>({})) as {error?:unknown};
  const reason=(typeof body.error==='string'&&/^[a-z0-9_]{1,120}$/u.test(body.error)?body.error:`http_${response.status}`);
  if(response.status===409)return receipt('STALE',{reason:reason==='http_409'?'record_changed':reason});
  if(response.status===403)return receipt('REVOKED',{reason:'grant_revoked'});
  if([400,404,422].includes(response.status))return receipt('REJECTED',{reason});
  throw Error(`Rockexplorer could not take the saved roped change yet (${response.status}). It stays on this device.`);
}

/** Records a later journal needs from an earlier one that has not reached the owner. */
export function ropedDependencies(batch:RockdevStoredRopedBatch):string[]{
  return batch.operations[0]!.batch.commands.flatMap(command=>command.operation==='CREATE'?(command.record.parentId?[command.record.parentId]:[]):[command.id]);
}
export {commandIds as ropedCommandIds};
