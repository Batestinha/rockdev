import {useMemo} from 'react';
import type {ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import type {ClimbingExplorerItem} from '@topomare/rockexplorer/climbing/explorer';
import type {ClimbingCommandBatch} from '@topomare/rockexplorer/climbing/record-state';
import {loadRopedChildren,loadRopedRecord,loadRopedSegments,saveRopedBatch} from './roped-api.js';
import {useRockdevOffline} from './RockdevOfflineContext.js';
import type {RopedLocalStatus} from './offline-roped.js';

/** Where the roped editor reads and saves. Connected, it is the owner; offline,
 * the saved owner snapshot with this device's queued batches, and a save
 * queues the same owner batch for replay. */
export type RopedSource={
  online:boolean;
  loadRecord(id:string,signal?:AbortSignal):Promise<ClimbingRecord>;
  loadChildren(id:string,signal?:AbortSignal):Promise<{items:ClimbingExplorerItem[];status?:ReadonlyMap<string,RopedLocalStatus>}>;
  loadSegments(signal?:AbortSignal):Promise<{items:ClimbingExplorerItem[]}>;
  save(batch:ClimbingCommandBatch,bases:readonly ClimbingRecord[]):Promise<'SAVED'|'QUEUED'>;
  canCreate(kind:'CLIFF'|'ROUTE'):boolean;
};
export function useRopedSource():RopedSource{
  const offline=useRockdevOffline();
  const {online,readRopedOffline,queueRopedBatch,canCapture}=offline;
  return useMemo<RopedSource>(()=>{
    if(online)return {online:true,loadRecord:loadRopedRecord,loadChildren:loadRopedChildren,loadSegments:loadRopedSegments,
      save:async batch=>{await saveRopedBatch(batch);return 'SAVED';},canCreate:()=>true};
    const view=async()=>{const value=await readRopedOffline();if(!value)throw Error('Unlock this account’s saved workspace to work on routes offline.');return value;};
    return {online:false,
      loadRecord:async id=>{const found=(await view()).records.get(id);
        if(!found)throw Error('Save routes for offline use while connected before editing this one offline.');
        if(found.status!=='SAVED')throw Error(found.status==='ON_DEVICE'?'This climb has changes waiting on this device. Sync them before editing it again.':
          'Review the saved change to this climb in Offline & Sync before editing it again.');
        return found.record;},
      loadChildren:async id=>{const value=await view();const page=value.page({parent:id,mode:'TREE',limit:5000});
        return {items:page.items,status:new Map(page.items.flatMap(item=>{const status=value.records.get(item.id)?.status;return status?[[item.id,status] as const]:[];}))};},
      loadSegments:async()=>({items:(await view()).segments}),
      save:async(batch,bases)=>{await queueRopedBatch(batch,bases);return 'QUEUED';},
      canCreate:kind=>canCapture(kind==='CLIFF'?'rockdev.location.create':'rockdev.topo.draw')};
  },[online,readRopedOffline,queueRopedBatch,canCapture]);
}
