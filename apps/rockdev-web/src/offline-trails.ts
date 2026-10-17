import {createTrailRecord,updateTrailRecord,trailFields,type TrailRecord,type RockdevOfflineTrailOperation} from '@topomare/rockdev-contracts';
import type {RockdevOfflineQueueEntry} from './offline-storage.js';

export function projectTrailOperation(actor:string,operation:RockdevOfflineTrailOperation):TrailRecord{
  return operation.kind==='TRAIL_CREATE'?createTrailRecord(actor,operation.trailId,operation,operation.observedAt):
    updateTrailRecord(operation.base,actor,operation.expectedRevision,operation.kind==='TRAIL_RETIRE'?null:trailFields({...operation,name:operation.name===undefined?operation.base.name:operation.name}),operation.observedAt);
}
export type TrailJournalItem={record:TrailRecord;status:'SYNCED'|'LOCAL'|'REVIEW';operation?:RockdevOfflineTrailOperation;batchId?:string;current?:TrailRecord};
export function trailJournalRecords(records:readonly TrailRecord[],entries:readonly RockdevOfflineQueueEntry[],actor:string):TrailJournalItem[]{
  const result=new Map(records.map(record=>[record.trailId,{record,status:'SYNCED' as const} as TrailJournalItem]));
  for(const entry of entries){if(entry.batch.schemaVersion!==12||entry.batch.accountId!==actor)continue;
    for(const operation of entry.batch.operations){
      const receipt=entry.receipt&&'schemaVersion' in entry.receipt&&entry.receipt.schemaVersion===12?
        entry.receipt.results.find(value=>value.operationId===operation.operationId):undefined;
      const previous=result.get(operation.trailId),applied=receipt?.trailMutation?.record;
      if(receipt?.status==='APPLIED'&&applied){if(!previous||previous.record.revision<=applied.revision)result.set(operation.trailId,{record:applied,status:'SYNCED'});continue;}
      const review=!!receipt&&receipt.status!=='DEFERRED';
      result.set(operation.trailId,{record:projectTrailOperation(actor,operation),status:review?'REVIEW':'LOCAL',operation,batchId:entry.batch.batchId,
        ...(previous?{current:previous.record}:{})});
    }
  }
  return [...result.values()];
}
