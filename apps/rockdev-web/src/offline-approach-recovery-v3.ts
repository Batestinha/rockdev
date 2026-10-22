import {type RockdevOfflineWorkspaceManifestV16} from '@topomare/rockdev-contracts';
import {
  RockdevOfflineApproachOperationV11Schema,canonicalJson,isRockdevOfflineApproachOperation,
  isRockdevOfflineApproachOperationV11,type ApproachCoordinate,type ApproachRecordV3,type ApproachSection,
  type RockdevOfflineApproachContextV3,type RockdevOfflineApproachOperation,
  type RockdevOfflineApproachOperationV11,type RockdevOfflineWorkspaceManifestV14,type RockdevOfflineWorkspaceManifestV15,
} from '@topomare/rockdev-contracts';
import {approachJournalDraftsV3,projectApproachOperationV3} from './offline-approach-drafts-v3.js';
import type {RockdevOfflineQueueEntry} from './offline-storage.js';
import {IncrementalSha256} from './sha256-incremental.js';

export type LegacyApproachOwnerSelection={sectorId:string;pathId:string};
const key=(owner:LegacyApproachOwnerSelection)=>`${owner.sectorId}:${owner.pathId}`;
const missing=()=>new Error('The draft’s target is no longer available. Its original operation and receipt remain retained.');
const sha=(value:unknown)=>new IncrementalSha256().update(new TextEncoder().encode(canonicalJson(value))).digestHex();
const same=(left:ApproachCoordinate,right:ApproachCoordinate)=>left[0]===right[0]&&left[1]===right[1];

function resultFor(entry:RockdevOfflineQueueEntry,operationId:string){
  return entry.receipt&&'results' in entry.receipt?entry.receipt.results.find(result=>
    'operationId' in result&&result.operationId===operationId):undefined;
}

/** A rebased recovery never drops an unresolved legacy dependency. An applied
 * v11 recovery descendant is accepted without changing the original journal. */
function requireResolvedDependencies(original:RockdevOfflineApproachOperation,source:RockdevOfflineQueueEntry,
  entries:readonly RockdevOfflineQueueEntry[]){
  const references=[...(original.journalDependencies??[]),...(original.dependsOn??[]).map(operationId=>({
    batchId:source.batch.batchId,operationId,
  }))];
  for(const reference of references){
    const dependency=entries.find(entry=>entry.batch.batchId===reference.batchId);
    if(dependency&&resultFor(dependency,reference.operationId)?.status==='APPLIED')continue;
    const recovered=entries.some(entry=>entry.batch.schemaVersion===11&&entry.batch.operations.some(operation=>
      isRockdevOfflineApproachOperationV11(operation)&&operation.legacyRecoveryOf?.batchId===reference.batchId&&
      operation.legacyRecoveryOf.operationId===reference.operationId&&resultFor(entry,operation.operationId)?.status==='APPLIED'));
    if(!recovered)throw Error('Sync or recover this draft’s dependencies first. Their original requests remain retained.');
  }
}

function exactConnectors(sections:ApproachSection[],start:ApproachCoordinate,end:ApproachCoordinate){
  const first=sections[0]?.coordinates[0],last=sections.at(-1)?.coordinates.at(-1);if(!first||!last)throw missing();
  return [...(same(start,first)?[]:[{mode:'FREE' as const,coordinates:[start,first]}]),...sections,
    ...(same(last,end)?[]:[{mode:'FREE' as const,coordinates:[last,end]}])];
}

function currentApproach(access:RockdevOfflineApproachContextV3,id:string):ApproachRecordV3{
  const approach=access.approaches.find(value=>value.approachId===id&&!value.retiredAt);if(!approach)throw missing();return approach;
}
function contexts(access:RockdevOfflineApproachContextV3,approachId:string,owners?:readonly LegacyApproachOwnerSelection[]){
  const selected=owners?new Set(owners.map(key)):undefined;
  return access.ownerContext.filter(context=>context.approachId===approachId&&(!selected||selected.has(key(context))));
}
function activeOwners(approach:ApproachRecordV3,pathId?:string){
  return approach.owners.filter(owner=>!owner.retiredAt&&(!pathId||owner.pathId===pathId))
    .map(({sectorId,pathId})=>({sectorId,pathId}));
}
function withoutEntry<T extends {entryPointId:string}>(path:T){const {entryPointId:_entry,...retained}=path;return retained;}

function rebaseLegacyOperation(original:RockdevOfflineApproachOperation,access:RockdevOfflineApproachContextV3,
  selectedOwners?:readonly LegacyApproachOwnerSelection[]):RockdevOfflineApproachOperationV11{
  const common={kind:original.kind,operationId:original.operationId,observedAt:original.observedAt};
  switch(original.kind){
    case 'APPROACH_CREATE':{
      if(access.approaches.some(approach=>approach.approachId===original.approachId))
        throw Error('This approach identity now exists. Open its current Sector before recovering the retained create draft.');
      if(!access.parkings.some(parking=>parking.parkingId===original.parkingId&&!parking.tombstonedAt))
        throw Error('The original parking is unavailable. Create or choose parking before redrawing this retained approach.');
      const {dependsOn:_depends,journalDependencies:_journal,paths,...fields}=original;
      return RockdevOfflineApproachOperationV11Schema.parse({...fields,...common,paths:paths.map(withoutEntry)});
    }
    case 'APPROACH_IDENTITY':{
      const approach=currentApproach(access,original.approachId),{dependsOn:_depends,journalDependencies:_journal,
        ownerContext:_context,expectedIdentityRevision:_revision,...fields}=original;
      return RockdevOfflineApproachOperationV11Schema.parse({...fields,...common,expectedIdentityRevision:approach.identityRevision,
        ownerContext:original.parkingId&&original.parkingId!==approach.parkingId?contexts(access,approach.approachId):[]});
    }
    case 'APPROACH_SEGMENT':{
      const approach=currentApproach(access,original.approachId),segment=approach.segments.find(value=>
        value.segmentId===original.segmentId&&!value.retiredAt);if(!segment)throw missing();
      const available=activeOwners(approach).filter(owner=>original.selectedPathIds.includes(owner.pathId)),chosen=selectedOwners??available,
        allowed=new Set(available.map(key));
      if(!chosen.length||chosen.some(owner=>!allowed.has(key(owner))))
        throw Error('Choose at least one current Sector/path association that still uses the original shared segment.');
      const first=segment.sections[0]?.coordinates[0],last=segment.sections.at(-1)?.coordinates.at(-1);if(!first||!last)throw missing();
      return RockdevOfflineApproachOperationV11Schema.parse({...common,approachId:original.approachId,segmentId:original.segmentId,
        expectedSegmentRevision:segment.revision,selectedOwners:chosen,sections:exactConnectors(original.sections,first,last),
        ownerContext:contexts(access,approach.approachId,chosen)});
    }
    case 'APPROACH_PATH':{
      const approach=currentApproach(access,original.approachId),path=approach.paths.find(value=>value.pathId===original.pathId&&!value.retiredAt);
      if(!path)throw missing();const originalSectors=new Set(original.ownerContext.map(context=>context.sectorId));
      const owners=activeOwners(approach,path.pathId).filter(owner=>!originalSectors.size||originalSectors.has(owner.sectorId));
      if(!owners.length)throw Error('The original Sector no longer owns this path. Open a current Sector and make a new scoped edit.');
      return RockdevOfflineApproachOperationV11Schema.parse({...common,approachId:original.approachId,pathId:original.pathId,
        selectedSectorIds:owners.map(owner=>owner.sectorId),ownerContext:contexts(access,approach.approachId,owners),
        ...(original.geometry?{geometry:{expectedRevision:path.geometryRevision,segmentIds:original.geometry.segmentIds}}:{}),
        ...(original.notes?{notes:{...original.notes,expectedRevision:path.notesRevision}}:{}),
        ...(original.characteristics?{characteristics:{...original.characteristics,expectedRevision:path.characteristicsRevision,
          expectedGeometryRevision:path.geometryRevision+(original.geometry?1:0)}}:{}),
      });
    }
    case 'APPROACH_OWNERS':{
      const approach=currentApproach(access,original.approachId);
      return RockdevOfflineApproachOperationV11Schema.parse({...common,approachId:original.approachId,
        expectedMembershipRevision:approach.membershipRevision,owners:original.owners,ownerContext:contexts(access,approach.approachId),
        newSegments:original.newSegments,newPaths:original.newPaths.map(withoutEntry),
        ...(original.sharedSegmentRevisions?{sharedSegmentRevisions:original.sharedSegmentRevisions.map(reference=>({
          segmentId:reference.segmentId,expectedRevision:approach.segments.find(segment=>segment.segmentId===reference.segmentId)?.revision??reference.expectedRevision,
        }))}:{}),
      });
    }
    case 'APPROACH_RETIRE':{
      const approach=currentApproach(access,original.approachId);
      return RockdevOfflineApproachOperationV11Schema.parse({...common,approachId:original.approachId,
        expectedIdentityRevision:approach.identityRevision,expectedMembershipRevision:approach.membershipRevision,
        reason:original.reason,ownerContext:contexts(access,approach.approachId)});
    }
    case 'APPROACH_PREFERENCES':{
      const preference=access.sectorPreferences.find(value=>value.sectorId===original.sectorId);if(!preference)throw missing();
      const owners=access.approaches.filter(approach=>!approach.retiredAt).flatMap(approach=>approach.owners.filter(owner=>
        owner.sectorId===original.sectorId&&!owner.retiredAt).map(owner=>({approachId:approach.approachId,pathId:owner.pathId})));
      return RockdevOfflineApproachOperationV11Schema.parse({...common,sectorId:original.sectorId,expectedRevision:preference.revision,
        preferences:owners.map(owner=>({...owner,tier:original.preferences.find(value=>value.approachId===owner.approachId)?.tier??null}))});
    }
    case 'APPROACH_PARKING_CREATE':{
      const {dependsOn:_depends,journalDependencies:_journal,...fields}=original;
      return RockdevOfflineApproachOperationV11Schema.parse({...fields,...common});
    }
    case 'APPROACH_PARKING_UPDATE':{
      const parking=access.parkings.find(value=>value.parkingId===original.parkingId&&!value.tombstonedAt);if(!parking)throw missing();
      const affected=access.approaches.filter(approach=>!approach.retiredAt&&approach.parkingId===original.parkingId);
      return RockdevOfflineApproachOperationV11Schema.parse({...common,parkingId:original.parkingId,
        expectedRevision:parking.aggregateRevision,name:original.name,notes:original.notes,location:original.location,
        provenance:original.provenance,placeIds:original.placeIds,...(original.capacity?{capacity:original.capacity}:{}),
        ownerContext:affected.flatMap(approach=>contexts(access,approach.approachId))});
    }
    case 'APPROACH_ENDPOINT_RETIRE':{
      if(original.endpointKind==='ENTRY_POINT')throw Error('Named Sector entries are historical evidence in access v3. This retained entry draft cannot be converted into a parking or path automatically.');
      const parking=access.parkings.find(value=>value.parkingId===original.endpointId&&!value.tombstonedAt);if(!parking)throw missing();
      const affected=access.approaches.filter(approach=>!approach.retiredAt&&approach.parkingId===original.endpointId);
      return RockdevOfflineApproachOperationV11Schema.parse({kind:'APPROACH_PARKING_RETIRE',operationId:original.operationId,
        observedAt:original.observedAt,parkingId:original.endpointId,expectedRevision:parking.aggregateRevision,reason:original.reason,
        ownerContext:affected.flatMap(approach=>contexts(access,approach.approachId))});
    }
    case 'APPROACH_ENTRY_CREATE':case 'APPROACH_ENTRY_UPDATE':
      throw Error('Named Sector entries are historical evidence in access v3. This retained entry draft cannot be converted automatically.');
  }
}

/** Build a user-reviewed v11 operation from one retained v10 operation. The
 * v10 bytes and any receipt stay untouched; the link stores their digest. */
export function prepareOfflineApproachRecoveryV3(batchId:string,operationId:string,w:RockdevOfflineWorkspaceManifestV14|RockdevOfflineWorkspaceManifestV15|RockdevOfflineWorkspaceManifestV16,
  entries:readonly RockdevOfflineQueueEntry[],selectedOwners?:readonly LegacyApproachOwnerSelection[]){
  const source=entries.find(entry=>entry.batch.batchId===batchId);
  if(source?.batch.schemaVersion!==10||source.batch.accountId!==w.snapshot.accountId)
    throw Error('Unlock the account that owns this original approach draft.');
  const original=source.batch.operations.find(operation=>operation.operationId===operationId),result=resultFor(source,operationId);
  if(!original||!isRockdevOfflineApproachOperation(original))throw Error('This batch has no retained legacy approach operation.');
  if(result?.status==='APPLIED')throw Error('This original approach draft was already applied.');
  if(result&&!['STALE','REVOKED','REJECTED','DEFERRED'].includes(result.status))
    throw Error('This legacy receipt is not eligible for recovery.');
  requireResolvedDependencies(original,source,entries);
  const current=approachJournalDraftsV3(w.access,entries,w.snapshot.accountId).access;
  const rebased=rebaseLegacyOperation(original,current,selectedOwners),operationSha256=sha(original);
  const revisionKey=sha({original,rebased,current,stateSha256:w.snapshot.stateSha256});
  const operation=RockdevOfflineApproachOperationV11Schema.parse({...rebased,legacyRecoveryOf:{batchId,operationId,
    operationSha256,revisionKey}});
  const access=projectApproachOperationV3(current,operation,w.snapshot.accountId);
  return {operation,access,current,original,revisionKey,operationSha256,deviceId:source.batch.deviceId};
}
