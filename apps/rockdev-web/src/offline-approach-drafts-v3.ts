import {
  ApproachCreateRequestV3Schema,ApproachIdentityPatchV3Schema,ApproachMembershipPatchV3Schema,
  ApproachPathPatchV3Schema,ApproachRetireV3Schema,ApproachSegmentPatchV3Schema,
  RockdevParkingCreateRequestV3Schema,RockdevParkingRetireRequestV3Schema,RockdevParkingUpdateRequestV3Schema,
  SectorApproachPreferencesV3Schema,approachComponentIdentity,canonicalJson,connectApproachParkingV3,
  createApproachRecordV3,editApproachIdentityV3,editApproachMembershipV3,editApproachPathV3,editApproachSegmentV3,
  isRockdevOfflineApproachOperationV11,retireApproachV3,rockdevOfflineApproachRequestV11,
  type ApproachRecordV3,type RockdevOfflineApproachContextV3,type RockdevOfflineApproachOperationV11,
} from '@topomare/rockdev-contracts';
import type {RockdevOfflineQueueEntry} from './offline-storage.js';

const ownerKey=(owner:{sectorId:string;pathId:string})=>`${owner.sectorId}:${owner.pathId}`;
function refreshContext(access:RockdevOfflineApproachContextV3){
  for(const approach of access.approaches)for(const owner of approach.owners){
    const revision=access.sectorPreferences.find(preference=>preference.sectorId===owner.sectorId)?.revision??1;
    owner.preferenceRevision=revision;
    const tiers=access.approaches.filter(item=>!item.retiredAt).flatMap(item=>item.owners.filter(candidate=>
      candidate.sectorId===owner.sectorId&&!candidate.retiredAt&&candidate.preferenceTier!==null).map(candidate=>candidate.preferenceTier!));
    owner.preferred=!approach.retiredAt&&!owner.retiredAt&&owner.preferenceTier!==null&&owner.preferenceTier===Math.min(...tiers);
  }
  access.ownerContext=access.approaches.filter(approach=>!approach.retiredAt).flatMap(approach=>approach.owners.filter(owner=>!owner.retiredAt)
    .map(owner=>({approachId:approach.approachId,sectorId:owner.sectorId,pathId:owner.pathId,
      geometryRevision:approach.paths.find(path=>path.pathId===owner.pathId)!.geometryRevision,
      membershipRevision:owner.membershipRevision,preferenceRevision:owner.preferenceRevision})));
}

/** Preview only. Encrypted journals and signed snapshots remain immutable. */
export function projectApproachOperationV3(saved:RockdevOfflineApproachContextV3,operation:RockdevOfflineApproachOperationV11,
  actorId:string):RockdevOfflineApproachContextV3{
  const access=structuredClone(saved),op=structuredClone(operation),request=rockdevOfflineApproachRequestV11(op);
  const current=()=>{const approach=access.approaches.find(item=>item.approachId===('approachId' in op?op.approachId:''));
    if(!approach)throw Error('The original approach is unavailable in this saved workspace.');return approach;};
  const replace=(record:ApproachRecordV3)=>{const index=access.approaches.findIndex(item=>item.approachId===record.approachId);
    if(index<0)throw Error('Save this approach before editing its components.');access.approaches[index]=record;};
  const connect=(record:ApproachRecordV3,pathIds:string[],coordinate:[number,number])=>connectApproachParkingV3(record,pathIds,coordinate,
    pathId=>approachComponentIdentity(op.operationId,`parking:${record.approachId}:${pathId}`));
  switch(op.kind){
    case 'APPROACH_CREATE':{
      const input=ApproachCreateRequestV3Schema.parse(request),parking=access.parkings.find(item=>item.parkingId===input.parkingId&&!item.tombstonedAt);
      if(input.legacyRoute)throw Error('Historical Sector reassignment requires current online source evidence.');
      if(input.parkingId&&!parking)throw Error('Save this parking before drawing from it.');
      const record=createApproachRecordV3(actorId,input);
      if(parking&&record.paths.some(path=>canonicalJson(path.coordinates[0])!==canonicalJson(parking.location.coordinates)))
        throw Error('Every new path must begin at the exact saved parking coordinate.');
      if(access.approaches.some(item=>item.approachId===record.approachId))throw Error('This original approach identity already exists.');
      access.approaches.push(record);for(const owner of record.owners)if(!access.sectorPreferences.some(p=>p.sectorId===owner.sectorId))
        access.sectorPreferences.push({sectorId:owner.sectorId,revision:1});break;
    }
    case 'APPROACH_IDENTITY':{
      const old=current(),record=editApproachIdentityV3(old,ApproachIdentityPatchV3Schema.parse(request));
      if(record.parkingId&&record.parkingId!==old.parkingId){const parking=access.parkings.find(item=>item.parkingId===record.parkingId&&!item.tombstonedAt);
        if(!parking)throw Error('Save this parking before assigning it.');replace(connect(record,record.paths.map(path=>path.pathId),parking.location.coordinates));}
      else replace(record);break;
    }
    case 'APPROACH_SEGMENT':replace(editApproachSegmentV3(current(),op.segmentId,ApproachSegmentPatchV3Schema.parse(request)).record);break;
    case 'APPROACH_PATH':replace(editApproachPathV3(current(),op.pathId,actorId,ApproachPathPatchV3Schema.parse(request)).record);break;
    case 'APPROACH_OWNERS':replace(editApproachMembershipV3(current(),actorId,ApproachMembershipPatchV3Schema.parse(request)));break;
    case 'APPROACH_RETIRE':replace(retireApproachV3(current(),ApproachRetireV3Schema.parse(request),op.observedAt));break;
    case 'APPROACH_PREFERENCES':{
      const input=SectorApproachPreferencesV3Schema.parse(request),preference=access.sectorPreferences.find(p=>p.sectorId===op.sectorId);
      if(!preference||preference.revision!==input.expectedRevision)throw Error('Sector preference changed; compare the complete saved ranking.');
      const owners=access.approaches.filter(a=>!a.retiredAt).flatMap(a=>a.owners.filter(owner=>owner.sectorId===op.sectorId&&!owner.retiredAt));
      if(input.preferences.length!==owners.length||input.preferences.some(value=>!owners.some(owner=>
        owner.approachId===value.approachId&&owner.pathId===value.pathId)))throw Error('Rank every current Sector/path alternative.');
      for(const owner of owners)owner.preferenceTier=input.preferences.find(value=>value.approachId===owner.approachId&&
        value.pathId===owner.pathId)!.tier;preference.revision++;break;
    }
    case 'APPROACH_PARKING_CREATE':{
      const {mutationId:_mutation,observedAt:_observed,...parking}=RockdevParkingCreateRequestV3Schema.parse(request);
      if(access.parkings.some(item=>item.parkingId===parking.parkingId))throw Error('Parking identity already exists.');
      access.parkings.push({...parking,name:parking.name??'Parking pending sync',aggregateRevision:1,geometryRevision:1});break;
    }
    case 'APPROACH_PARKING_UPDATE':{
      const input=RockdevParkingUpdateRequestV3Schema.parse(request),parking=access.parkings.find(item=>item.parkingId===op.parkingId);
      if(!parking||parking.tombstonedAt||parking.aggregateRevision!==input.expectedRevision)throw Error('Parking changed; compare its current revision.');
      const moved=canonicalJson(parking.location)!==canonicalJson(input.location),
        {mutationId:_mutation,observedAt:_observed,ownerContext:_context,expectedRevision:_revision,...fields}=input;
      Object.assign(parking,fields,{name:fields.name??'Parking pending sync',aggregateRevision:parking.aggregateRevision+1,geometryRevision:parking.geometryRevision+(moved?1:0)});
      if(moved)for(const approach of access.approaches.filter(item=>!item.retiredAt&&item.parkingId===op.parkingId))
        replace(connect(approach,approach.paths.map(path=>path.pathId),input.location.coordinates));break;
    }
    case 'APPROACH_PARKING_RETIRE':{
      const input=RockdevParkingRetireRequestV3Schema.parse(request),parking=access.parkings.find(item=>item.parkingId===op.parkingId);
      if(!parking||parking.tombstonedAt||parking.aggregateRevision!==input.expectedRevision)throw Error('Parking changed; compare its current revision.');
      if(access.approaches.some(item=>!item.retiredAt&&item.parkingId===op.parkingId))
        throw Error('Retire or reassign every approach using this parking first.');
      parking.tombstonedAt=op.observedAt;parking.aggregateRevision++;break;
    }
  }
  refreshContext(access);return access;
}

function reflected(access:RockdevOfflineApproachContextV3,operation:RockdevOfflineApproachOperationV11){
  const approach='approachId' in operation?access.approaches.find(item=>item.approachId===operation.approachId):undefined;
  switch(operation.kind){
    case 'APPROACH_CREATE':return Boolean(approach);
    case 'APPROACH_IDENTITY':return Boolean(approach&&approach.identityRevision>operation.expectedIdentityRevision);
    case 'APPROACH_SEGMENT':return Boolean(approach&&operation.selectedOwners.every(selected=>{const owner=approach.owners.find(item=>
      ownerKey(item)===ownerKey(selected)),baseline=operation.ownerContext.find(item=>ownerKey(item)===ownerKey(selected));
      return owner&&baseline&&approach.paths.find(path=>path.pathId===owner.pathId)!.geometryRevision>baseline.geometryRevision;}));
    case 'APPROACH_PATH':{const path=approach?.paths.find(item=>item.pathId===operation.pathId);return Boolean(path&&
      (!operation.geometry||path.geometryRevision>operation.geometry.expectedRevision)&&(!operation.notes||path.notesRevision>operation.notes.expectedRevision)&&
      (!operation.characteristics||path.characteristicsRevision>operation.characteristics.expectedRevision)&&
      (!operation.exposure||path.characteristicsRevision>operation.exposure.expectedRevision));}
    case 'APPROACH_OWNERS':return Boolean(approach&&approach.membershipRevision>operation.expectedMembershipRevision);
    case 'APPROACH_RETIRE':return Boolean(approach?.retiredAt);
    case 'APPROACH_PREFERENCES':return (access.sectorPreferences.find(item=>item.sectorId===operation.sectorId)?.revision??0)>operation.expectedRevision;
    case 'APPROACH_PARKING_CREATE':return access.parkings.some(item=>item.parkingId===operation.parkingId);
    case 'APPROACH_PARKING_UPDATE':return (access.parkings.find(item=>item.parkingId===operation.parkingId)?.aggregateRevision??0)>operation.expectedRevision;
    case 'APPROACH_PARKING_RETIRE':return Boolean(access.parkings.find(item=>item.parkingId===operation.parkingId)?.tombstonedAt);
  }
}

export function approachJournalDraftsV3(saved:RockdevOfflineApproachContextV3,queue:readonly RockdevOfflineQueueEntry[],actorId:string){
  let access=saved;const retained:{batchId:string;operation:RockdevOfflineApproachOperationV11}[]=[],
    issues:{batchId:string;operationId:string;message:string}[]=[];
  for(const entry of [...queue].sort((left,right)=>left.batch.sequence-right.batch.sequence)){
    if(entry.batch.schemaVersion!==11||entry.batch.accountId!==actorId)continue;
    for(const operation of entry.batch.operations){if(!isRockdevOfflineApproachOperationV11(operation))continue;
      const result=entry.receipt&&'results' in entry.receipt?entry.receipt.results.find(item=>'operationId' in item&&item.operationId===operation.operationId):undefined;
      if(result&&result.status!=='DEFERRED'&&result.status!=='APPLIED')continue;
      if(result?.status==='APPLIED'&&reflected(access,operation))continue;
      try{access=projectApproachOperationV3(access,operation,actorId);if(result?.status!=='APPLIED')retained.push({batchId:entry.batch.batchId,operation});}
      catch(error){issues.push({batchId:entry.batch.batchId,operationId:operation.operationId,
        message:error instanceof Error?error.message:String(error)});}
    }
  }
  return {access,retained,issues};
}
