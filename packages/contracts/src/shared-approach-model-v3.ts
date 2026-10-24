import {z} from 'zod';
import {ApproachCreateRequestV3Schema,ApproachIdentityPatchV3Schema,ApproachMembershipPatchV3Schema,
  ApproachPathPatchV3Schema,ApproachRecordV3Schema,ApproachRetireV3Schema,ApproachSegmentPatchV3Schema,
  type ApproachRecordV3,type ApproachPathRecordV3,type ApproachOwnerContextV3Schema} from './rockdev-access-v3.js';
import {approachLength,joinApproachCoordinates,type ApproachSection} from './approach-network.js';
import {canonicalJson} from './canonical-json.js';
import {approachComponentIdentity,RockdevSharedApproachError,approachConflict} from './shared-approach-model.js';

type Context=z.infer<typeof ApproachOwnerContextV3Schema>;
type Association={sectorId:string;pathId:string};
const key=(owner:Association)=>`${owner.sectorId}:${owner.pathId}`;
function equalRevision(actual:number,expected:number,component:string){if(actual!==expected)approachConflict(`${component} changed; compare the saved draft with its current revision`);}
function active(record:ApproachRecordV3){if(record.retiredAt)throw new RockdevSharedApproachError('resource_unavailable','This approach is retired');}
export function requireApproachOwnerContextV3(record:ApproachRecordV3,associations:readonly Association[],context:readonly Context[],geometry:boolean){
  for(const association of associations){const owner=record.owners.find(o=>key(o)===key(association));
    if(!owner||owner.retiredAt)throw new RockdevSharedApproachError('invalid_membership','The selected Sector/path association is not active');
    const saved=context.find(c=>c.approachId===record.approachId&&key(c)===key(owner));
    if(!saved)throw new RockdevSharedApproachError('missing_owner_context','Save editing context for every affected Sector/path association');
    equalRevision(owner.membershipRevision,saved.membershipRevision,'Sector/path ownership');
    if(geometry)equalRevision(record.paths.find(p=>p.pathId===owner.pathId)!.geometryRevision,saved.geometryRevision,'Path geometry');
  }
}
export function resolveApproachPathV3(record:Pick<ApproachRecordV3,'segments'>,path:Pick<ApproachPathRecordV3,'segmentIds'>){
  const coordinates=joinApproachCoordinates(path.segmentIds.map(id=>{const segment=record.segments.find(s=>s.segmentId===id&&!s.retiredAt);
    if(!segment)throw new RockdevSharedApproachError('invalid_geometry','The complete path references a missing segment');
    return joinApproachCoordinates(segment.sections.map(section=>section.coordinates));}));
  const distanceMetres=approachLength(coordinates);
  if(distanceMetres<=0||distanceMetres>100_000)throw new RockdevSharedApproachError('invalid_geometry','A complete approach must be longer than zero and at most 100 km');
  return {coordinates,distanceMetres};
}
function changedGeometry(record:ApproachRecordV3,path:ApproachPathRecordV3){
  const resolved=resolveApproachPathV3(record,path);
  if(canonicalJson(path.coordinates)===canonicalJson(resolved.coordinates))throw new RockdevSharedApproachError('no_change','The complete path geometry is unchanged');
  Object.assign(path,resolved);path.geometryRevision++;
  path.characteristics=path.characteristics.map(characteristic=>({...characteristic,
    status:characteristic.geometryRevision===path.geometryRevision?'ACTIVE' as const:'NEEDS_REVIEW' as const}));
}
export function createApproachRecordV3(actorUserId:string,input:z.infer<typeof ApproachCreateRequestV3Schema>):ApproachRecordV3{
  const request=ApproachCreateRequestV3Schema.parse(input),segments=request.segments.map(segment=>({...segment,revision:1}));
  const paths=request.paths.map(path=>({...path,geometryRevision:1,notesRevision:1,characteristicsRevision:1,
    ...resolveApproachPathV3({segments},path),characteristics:path.characteristics.map(characteristic=>({...characteristic,
      geometryRevision:1,status:'ACTIVE' as const,observedAt:request.observedAt,actorUserId}))}));
  return ApproachRecordV3Schema.parse({approachId:request.approachId,name:request.name,parkingId:request.parkingId,
    identityRevision:1,membershipRevision:1,segments,paths,owners:request.owners.map(owner=>({...owner,
      approachId:request.approachId,membershipRevision:1,preferenceTier:null,preferenceRevision:1,preferred:false}))});
}
export function editApproachIdentityV3(current:ApproachRecordV3,input:z.infer<typeof ApproachIdentityPatchV3Schema>){
  active(current);const request=ApproachIdentityPatchV3Schema.parse(input),next=structuredClone(current);
  equalRevision(next.identityRevision,request.expectedIdentityRevision,'Approach identity');
  if(request.parkingId!==undefined&&request.parkingId!==next.parkingId){
    requireApproachOwnerContextV3(current,current.owners.filter(owner=>!owner.retiredAt),request.ownerContext,true);next.parkingId=request.parkingId;
  }
  if(request.name!==undefined)next.name=request.name;
  if(next.name===current.name&&next.parkingId===current.parkingId)throw new RockdevSharedApproachError('no_change','Approach identity is unchanged');
  next.identityRevision++;return ApproachRecordV3Schema.parse(next);
}
function forkPartiallySelectedPaths(next:ApproachRecordV3,selected:readonly Association[],mutationId:string){
  const forkedPathIds:string[]=[],pathMap=new Map<string,string>();let membershipChanged=false;
  for(const pathId of [...new Set(selected.map(owner=>owner.pathId))]){
    const selectedSectors=selected.filter(owner=>owner.pathId===pathId).map(owner=>owner.sectorId).sort();
    const all=next.owners.filter(owner=>owner.pathId===pathId&&!owner.retiredAt);
    if(all.length===selectedSectors.length){pathMap.set(pathId,pathId);continue;}
    const original=next.paths.find(path=>path.pathId===pathId&&!path.retiredAt);
    if(!original)throw new RockdevSharedApproachError('resource_not_found','Selected path was not found');
    const forkedPathId=approachComponentIdentity(mutationId,`path-fork:${next.approachId}:${pathId}:${selectedSectors.join(',')}`);
    if(next.paths.some(path=>path.pathId===forkedPathId))throw new RockdevSharedApproachError('idempotency_conflict','Forked path identity already exists');
    next.paths.push({...structuredClone(original),pathId:forkedPathId});forkedPathIds.push(forkedPathId);pathMap.set(pathId,forkedPathId);membershipChanged=true;
    for(const owner of next.owners.filter(owner=>owner.pathId===pathId&&selectedSectors.includes(owner.sectorId))){
      owner.pathId=forkedPathId;owner.membershipRevision++;
    }
  }
  if(membershipChanged)next.membershipRevision++;
  return {forkedPathIds,pathMap};
}
export function editApproachSegmentV3(current:ApproachRecordV3,segmentId:string,input:z.infer<typeof ApproachSegmentPatchV3Schema>){
  active(current);const request=ApproachSegmentPatchV3Schema.parse(input),next=structuredClone(current);
  const segment=next.segments.find(item=>item.segmentId===segmentId&&!item.retiredAt);
  if(!segment)throw new RockdevSharedApproachError('resource_not_found','Shared segment was not found');
  equalRevision(segment.revision,request.expectedSegmentRevision,'Shared segment');
  for(const association of request.selectedOwners){const path=current.paths.find(item=>item.pathId===association.pathId&&!item.retiredAt);
    if(!path?.segmentIds.includes(segmentId))throw new RockdevSharedApproachError('invalid_membership','Every selected association must use the edited segment');}
  requireApproachOwnerContextV3(current,request.selectedOwners,request.ownerContext,true);
  const {forkedPathIds,pathMap}=forkPartiallySelectedPaths(next,request.selectedOwners,request.mutationId);
  const selectedPathIds=[...new Set(request.selectedOwners.map(owner=>pathMap.get(owner.pathId)??owner.pathId))];
  const using=next.paths.filter(path=>path.segmentIds.includes(segmentId)&&!path.retiredAt);let forkedSegmentId:string|undefined;
  if(using.some(path=>!selectedPathIds.includes(path.pathId))){
    forkedSegmentId=approachComponentIdentity(request.mutationId,`segment-fork:${current.approachId}:${segmentId}:${selectedPathIds.sort().join(',')}`);
    if(next.segments.some(item=>item.segmentId===forkedSegmentId))throw new RockdevSharedApproachError('idempotency_conflict','Forked segment identity already exists');
    next.segments.push({segmentId:forkedSegmentId,revision:1,sections:request.sections});
    for(const path of using.filter(path=>selectedPathIds.includes(path.pathId)))path.segmentIds=path.segmentIds.map(id=>id===segmentId?forkedSegmentId!:id);
  }else{segment.sections=request.sections;segment.revision++;}
  for(const path of using.filter(path=>selectedPathIds.includes(path.pathId)))changedGeometry(next,path);
  return {record:ApproachRecordV3Schema.parse(next),forkedPathIds,...(forkedSegmentId?{forkedSegmentId}:{})};
}
export function editApproachPathV3(current:ApproachRecordV3,pathId:string,actorUserId:string,input:z.infer<typeof ApproachPathPatchV3Schema>){
  active(current);const request=ApproachPathPatchV3Schema.parse(input);
  const selected=request.selectedSectorIds.map(sectorId=>({sectorId,pathId}));
  requireApproachOwnerContextV3(current,selected,request.ownerContext,Boolean(request.geometry));
  const next=structuredClone(current),{forkedPathIds,pathMap}=forkPartiallySelectedPaths(next,selected,request.mutationId);
  const effectivePathId=pathMap.get(pathId)??pathId,path=next.paths.find(item=>item.pathId===effectivePathId&&!item.retiredAt);
  if(!path)throw new RockdevSharedApproachError('resource_not_found','Sector approach path was not found');
  if(request.geometry){equalRevision(path.geometryRevision,request.geometry.expectedRevision,'Path geometry');path.segmentIds=request.geometry.segmentIds;changedGeometry(next,path);}
  if(request.notes){equalRevision(path.notesRevision,request.notes.expectedRevision,'Path notes');path.notes=request.notes.value;path.notesRevision++;}
  if(request.characteristics){equalRevision(path.characteristicsRevision,request.characteristics.expectedRevision,'Path characteristics');
    equalRevision(path.geometryRevision,request.characteristics.expectedGeometryRevision,'Characteristic geometry basis');
    path.characteristics=request.characteristics.value.map(characteristic=>({...characteristic,geometryRevision:path.geometryRevision,
      status:'ACTIVE' as const,observedAt:request.observedAt,actorUserId}));}
  if(request.exposure){equalRevision(path.characteristicsRevision,request.exposure.expectedRevision,'Path exposure');
    equalRevision(path.geometryRevision,request.exposure.expectedGeometryRevision,'Exposure geometry basis');
    path.exposure=request.exposure.value===null?null:{rating:request.exposure.value,geometryRevision:path.geometryRevision,
      observedAt:request.observedAt,actorUserId};}
  if(request.distanceRating){equalRevision(path.characteristicsRevision,request.distanceRating.expectedRevision,'Path distance rating');
    equalRevision(path.geometryRevision,request.distanceRating.expectedGeometryRevision,'Distance rating geometry basis');
    path.distanceRating=request.distanceRating.value===null?null:{stars:request.distanceRating.value,geometryRevision:path.geometryRevision,
      observedAt:request.observedAt,actorUserId};}
  if(request.characteristics||request.exposure||request.distanceRating)path.characteristicsRevision++;
  return {record:ApproachRecordV3Schema.parse(next),pathId:effectivePathId,...(forkedPathIds[0]?{forkedPathId:forkedPathIds[0]}:{})};
}
export function editApproachMembershipV3(current:ApproachRecordV3,actorUserId:string,input:z.infer<typeof ApproachMembershipPatchV3Schema>){
  active(current);const request=ApproachMembershipPatchV3Schema.parse(input),next=structuredClone(current);
  equalRevision(current.membershipRevision,request.expectedMembershipRevision,'Approach owner membership');
  const changed=current.owners.filter(owner=>!request.owners.some(nextOwner=>key(nextOwner)===key(owner)));
  requireApproachOwnerContextV3(current,changed,request.ownerContext,false);
  const shared=[...new Set(request.newPaths.flatMap(path=>path.segmentIds).filter(id=>current.segments.some(segment=>segment.segmentId===id)))];
  if(shared.length!==(request.sharedSegmentRevisions??[]).length||(request.sharedSegmentRevisions??[]).some(segment=>!shared.includes(segment.segmentId)))
    throw new RockdevSharedApproachError('missing_owner_context','Review every reused shared segment revision');
  for(const id of shared)equalRevision(current.segments.find(segment=>segment.segmentId===id)!.revision,
    request.sharedSegmentRevisions!.find(segment=>segment.segmentId===id)!.expectedRevision,'Shared segment');
  if(request.newSegments.some(segment=>next.segments.some(old=>old.segmentId===segment.segmentId))||
    request.newPaths.some(path=>next.paths.some(old=>old.pathId===path.pathId)))throw new RockdevSharedApproachError('invalid_membership','New component identities must not replace existing components');
  next.segments.push(...request.newSegments.map(segment=>({...segment,revision:1})));
  next.paths.push(...request.newPaths.map(path=>({...path,geometryRevision:1,notesRevision:1,characteristicsRevision:1,
    ...resolveApproachPathV3(next,path),characteristics:path.characteristics.map(characteristic=>({...characteristic,
      geometryRevision:1,status:'ACTIVE' as const,observedAt:request.observedAt,actorUserId}))})));
  next.owners=request.owners.map(owner=>{const old=current.owners.find(item=>key(item)===key(owner));return old??{...owner,
    approachId:current.approachId,membershipRevision:current.membershipRevision+1,preferenceTier:null,preferenceRevision:1,preferred:false};});
  next.paths=next.paths.filter(path=>next.owners.some(owner=>owner.pathId===path.pathId));next.membershipRevision++;
  return ApproachRecordV3Schema.parse(next);
}
export function retireApproachV3(current:ApproachRecordV3,input:z.infer<typeof ApproachRetireV3Schema>,retiredAt:string){
  active(current);const request=ApproachRetireV3Schema.parse(input);equalRevision(current.identityRevision,request.expectedIdentityRevision,'Approach identity');
  equalRevision(current.membershipRevision,request.expectedMembershipRevision,'Approach owner membership');
  requireApproachOwnerContextV3(current,current.owners.filter(owner=>!owner.retiredAt),request.ownerContext,false);
  return ApproachRecordV3Schema.parse({...structuredClone(current),retiredAt});
}
export function connectApproachParkingV3(current:ApproachRecordV3,selectedPathIds:readonly string[],coordinate:[number,number],
  newId:(pathId:string)=>string=()=>globalThis.crypto.randomUUID()){
  const next=structuredClone(current);
  for(const path of next.paths.filter(item=>selectedPathIds.includes(item.pathId))){const old=path.coordinates[0]!;
    if(old[0]===coordinate[0]&&old[1]===coordinate[1])continue;
    const segmentId=newId(path.pathId),section:ApproachSection={mode:'FREE',coordinates:[coordinate,old]};
    if(next.segments.some(segment=>segment.segmentId===segmentId))throw new RockdevSharedApproachError('idempotency_conflict','Parking connector identity already exists');
    next.segments.push({segmentId,revision:1,sections:[section]});path.segmentIds=[segmentId,...path.segmentIds];changedGeometry(next,path);
  }
  return ApproachRecordV3Schema.parse(next);
}
