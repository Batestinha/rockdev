import {
  ApproachCreateRequestSchema,ApproachIdentityPatchSchema,ApproachMembershipPatchSchema,ApproachPathPatchSchema,
  ApproachRetireSchema,ApproachSegmentPatchSchema,RockdevParkingCreateRequestV2Schema,RockdevParkingUpdateRequestV2Schema,
  RockdevEntryCreateRequestV2Schema,RockdevEntryUpdateRequestV2Schema,
  approachComponentIdentity,canonicalJson,connectApproachEndpoint,createApproachRecord,editApproachIdentity,
  editApproachMembership,editApproachPath,editApproachSegment,retireApproach,rockdevOfflineApproachRequest,
  isRockdevOfflineApproachOperation,type ApproachRecord,type RockdevOfflineApproachContext,type RockdevOfflineApproachOperation,
} from '@topomare/rockdev-contracts';
import type {RockdevOfflineQueueEntry} from './offline-storage.js';

function refreshContext(access:RockdevOfflineApproachContext){
  for(const a of access.approaches)for(const o of a.owners){
    const revision=access.sectorPreferences.find(p=>p.sectorId===o.sectorId)?.revision??1;
    o.preferenceRevision=revision;
    const tiers=access.approaches.filter(a=>!a.retiredAt).flatMap(a=>a.owners.filter(n=>n.sectorId===o.sectorId&&!n.retiredAt&&n.preferenceTier!==null)
      .map(n=>n.preferenceTier!));
    o.preferred=!a.retiredAt&&!o.retiredAt&&o.preferenceTier!==null&&o.preferenceTier===Math.min(...tiers);
  }
  access.ownerContext=access.approaches.filter(a=>!a.retiredAt).flatMap(a=>a.owners.filter(o=>!o.retiredAt).map(o=>({
    approachId:a.approachId,sectorId:o.sectorId,pathId:o.pathId,geometryRevision:a.paths.find(p=>p.pathId===o.pathId)!.geometryRevision,
    membershipRevision:o.membershipRevision,preferenceRevision:o.preferenceRevision})));
}

/** Preview only: the signed snapshot and original encrypted requests remain
 * immutable. Server replay verifies endpoints, grants, pins and each component. */
export function projectApproachOperation(saved:RockdevOfflineApproachContext,op:RockdevOfflineApproachOperation,actorId:string):RockdevOfflineApproachContext{
  const access=structuredClone(saved),request=rockdevOfflineApproachRequest(op);
  const replace=(record:ApproachRecord)=>{const index=access.approaches.findIndex(a=>a.approachId===record.approachId);
    if(index<0)throw Error('Save this approach before editing its components.');access.approaches[index]=record;};
  const current=()=>{const a=access.approaches.find(a=>a.approachId===('approachId' in op?op.approachId:''));
    if(!a)throw Error('The original approach is unavailable in this saved workspace.');return a;};
  const connect=(a:ApproachRecord,paths:string[],coordinate:[number,number],end:'PARKING'|'ENTRY')=>connectApproachEndpoint(a,paths,coordinate,end,
    pathId=>approachComponentIdentity(op.operationId,`endpoint:${a.approachId}:${pathId}:${end}`));
  switch(op.kind){
    case 'APPROACH_CREATE':{
      const r=ApproachCreateRequestSchema.parse(request);
      if(r.legacyRoute)throw Error('Historical Sector reassignment requires current online source evidence.');
      if(access.approaches.some(a=>a.approachId===r.approachId))throw Error('This original approach identity already exists.');
      access.approaches.push(createApproachRecord(actorId,r));
      for(const owner of r.owners)if(!access.sectorPreferences.some(p=>p.sectorId===owner.sectorId))access.sectorPreferences.push({sectorId:owner.sectorId,revision:1});break;
    }
    case 'APPROACH_IDENTITY':{
      const old=current(),a=editApproachIdentity(old,ApproachIdentityPatchSchema.parse(request));
      if(a.parkingId!==old.parkingId){const parking=access.parkings.find(p=>p.parkingId===a.parkingId&&!p.tombstonedAt);
        if(!parking)throw Error('Save this parking before assigning it.');replace(connect(a,a.paths.map(p=>p.pathId),parking.location.coordinates,'PARKING'));
      }else replace(a);break;
    }
    case 'APPROACH_SEGMENT':replace(editApproachSegment(current(),op.segmentId,ApproachSegmentPatchSchema.parse(request)).record);break;
    case 'APPROACH_PATH':replace(editApproachPath(current(),op.pathId,actorId,ApproachPathPatchSchema.parse(request)));break;
    case 'APPROACH_OWNERS':replace(editApproachMembership(current(),actorId,ApproachMembershipPatchSchema.parse(request)));break;
    case 'APPROACH_RETIRE':replace(retireApproach(current(),ApproachRetireSchema.parse(request),op.observedAt));break;
    case 'APPROACH_PREFERENCES':{
      const preference=access.sectorPreferences.find(p=>p.sectorId===op.sectorId);
      if(!preference||preference.revision!==op.expectedRevision)throw Error('Sector preference changed; compare the complete saved ranking.');
      for(const a of access.approaches.filter(a=>!a.retiredAt)){const owner=a.owners.find(o=>o.sectorId===op.sectorId&&!o.retiredAt);
        if(owner){const pref=op.preferences.find(p=>p.approachId===a.approachId);if(!pref)throw Error('Rank every current approach of this Sector.');owner.preferenceTier=pref.tier;}}
      preference.revision++;break;
    }
    case 'APPROACH_PARKING_CREATE':{
      const {mutationId:_m,observedAt:_o,...p}=RockdevParkingCreateRequestV2Schema.parse(request);
      if(access.parkings.some(old=>old.parkingId===p.parkingId))throw Error('Parking identity already exists.');
      access.parkings.push({...p,aggregateRevision:1,geometryRevision:1});break;
    }
    case 'APPROACH_ENTRY_CREATE':{
      const {mutationId:_m,observedAt:_o,entryPointId,...p}=RockdevEntryCreateRequestV2Schema.parse(request);
      if(access.entryPoints.some(old=>old.accessPointId===entryPointId))throw Error('Entry identity already exists.');
      access.entryPoints.push({...p,accessPointId:entryPointId,aggregateRevision:1,geometryRevision:1});break;
    }
    case 'APPROACH_PARKING_UPDATE':case 'APPROACH_ENTRY_UPDATE':{
      const parking=op.kind==='APPROACH_PARKING_UPDATE',r=parking?RockdevParkingUpdateRequestV2Schema.parse(request):RockdevEntryUpdateRequestV2Schema.parse(request);
      const endpoint=parking?access.parkings.find(p=>p.parkingId===op.parkingId):access.entryPoints.find(p=>p.accessPointId===op.entryPointId);
      if(!endpoint||endpoint.aggregateRevision!==r.expectedRevision||endpoint.tombstonedAt)throw Error('Endpoint changed; compare its current revision.');
      const moved=canonicalJson(endpoint.location)!==canonicalJson(r.location);
      const {mutationId:_m,observedAt:_o,ownerContext:_c,expectedRevision:_r,...fields}=r;
      Object.assign(endpoint,fields,{aggregateRevision:endpoint.aggregateRevision+1,geometryRevision:endpoint.geometryRevision+(moved?1:0)});
      if(moved)for(const a of access.approaches.filter(a=>!a.retiredAt)){
        const paths=a.paths.filter(p=>parking?a.parkingId===op.parkingId:p.entryPointId===op.entryPointId).map(p=>p.pathId);
        if(paths.length)replace(connect(a,paths,r.location.coordinates,parking?'PARKING':'ENTRY'));}
      break;
    }
    case 'APPROACH_ENDPOINT_RETIRE':{
      const endpoint=op.endpointKind==='PARKING'?access.parkings.find(p=>p.parkingId===op.endpointId):access.entryPoints.find(p=>p.accessPointId===op.endpointId);
      if(!endpoint||endpoint.aggregateRevision!==op.expectedRevision||endpoint.tombstonedAt)throw Error('Endpoint changed; compare its current revision.');
      if(access.approaches.some(a=>!a.retiredAt&&(op.endpointKind==='PARKING'?a.parkingId===op.endpointId:a.paths.some(p=>p.entryPointId===op.endpointId))))
        throw Error('Retire or reassign every approach using this endpoint first.');
      endpoint.tombstonedAt=op.observedAt;endpoint.aggregateRevision++;break;
    }
  }
  refreshContext(access);return access;
}
export function projectApproachOperations(saved:RockdevOfflineApproachContext,operations:readonly RockdevOfflineApproachOperation[],actorId:string){
  let access=saved;for(const op of operations)access=projectApproachOperation(access,op,actorId);return access;
}
function reflected(access:RockdevOfflineApproachContext,op:RockdevOfflineApproachOperation):boolean{
  const a='approachId' in op?access.approaches.find(a=>a.approachId===op.approachId):undefined;
  switch(op.kind){
    case 'APPROACH_CREATE':return Boolean(a);
    case 'APPROACH_IDENTITY':return Boolean(a&&a.identityRevision>op.expectedIdentityRevision);
    case 'APPROACH_SEGMENT':return Boolean(a&&op.selectedPathIds.every(id=>{
      const baseline=op.ownerContext.find(c=>c.pathId===id),path=a.paths.find(p=>p.pathId===id);
      return baseline&&path&&path.geometryRevision>baseline.geometryRevision;}));
    case 'APPROACH_PATH':{const path=a?.paths.find(p=>p.pathId===op.pathId);return Boolean(path&&
      (!op.geometry||path.geometryRevision>op.geometry.expectedRevision)&&(!op.notes||path.notesRevision>op.notes.expectedRevision)&&
      (!op.characteristics||path.characteristicsRevision>op.characteristics.expectedRevision));}
    case 'APPROACH_OWNERS':return Boolean(a&&a.membershipRevision>op.expectedMembershipRevision);
    case 'APPROACH_RETIRE':return Boolean(a?.retiredAt);
    case 'APPROACH_PREFERENCES':return (access.sectorPreferences.find(p=>p.sectorId===op.sectorId)?.revision??0)>op.expectedRevision;
    case 'APPROACH_PARKING_CREATE':return access.parkings.some(p=>p.parkingId===op.parkingId);
    case 'APPROACH_ENTRY_CREATE':return access.entryPoints.some(p=>p.accessPointId===op.entryPointId);
    case 'APPROACH_PARKING_UPDATE':return (access.parkings.find(p=>p.parkingId===op.parkingId)?.aggregateRevision??0)>op.expectedRevision;
    case 'APPROACH_ENTRY_UPDATE':return (access.entryPoints.find(p=>p.accessPointId===op.entryPointId)?.aggregateRevision??0)>op.expectedRevision;
    case 'APPROACH_ENDPOINT_RETIRE':return Boolean(op.endpointKind==='PARKING'?access.parkings.find(p=>p.parkingId===op.endpointId)?.tombstonedAt:
      access.entryPoints.find(p=>p.accessPointId===op.endpointId)?.tombstonedAt);
  }
}
export function approachJournalDrafts(saved:RockdevOfflineApproachContext,queue:readonly RockdevOfflineQueueEntry[],actorId:string){
  let access=saved;const retained:{batchId:string;operation:RockdevOfflineApproachOperation}[]=[],issues:{batchId:string;operationId:string;message:string}[]=[];
  for(const entry of [...queue].sort((a,b)=>a.batch.sequence-b.batch.sequence)){
    if(entry.batch.schemaVersion!==10||entry.batch.accountId!==actorId)continue;
    for(const operation of entry.batch.operations){if(!isRockdevOfflineApproachOperation(operation))continue;
      const result=entry.receipt&&'results' in entry.receipt?entry.receipt.results.find(r=>'operationId' in r&&r.operationId===operation.operationId):undefined;
      // A lost workspace refresh can leave the durable applied receipt ahead
      // of the snapshot. Project it once until an authoritative refresh arrives.
      if(result&&result.status!=='DEFERRED'&&result.status!=='APPLIED')continue;
      if(result?.status==='APPLIED'&&reflected(access,operation))continue;
      try{access=projectApproachOperation(access,operation,actorId);
        if(result?.status!=='APPLIED')retained.push({batchId:entry.batch.batchId,operation});}
      catch(error){issues.push({batchId:entry.batch.batchId,operationId:operation.operationId,message:error instanceof Error?error.message:String(error)});}
    }
  }
  return {access,retained,issues};
}
