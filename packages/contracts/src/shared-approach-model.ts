import {z} from 'zod';
import {ApproachCreateRequestSchema,ApproachIdentityPatchSchema,ApproachMembershipPatchSchema,ApproachPathPatchSchema,
  ApproachRecordSchema,ApproachRetireSchema,ApproachSegmentPatchSchema,
  type ApproachRecord,type ApproachPathRecord,type ApproachOwnerContextSchema} from './rockdev-access-v2.js';
import {approachLength,joinApproachCoordinates,type ApproachSection} from './approach-network.js';
import {canonicalJson} from './canonical-json.js';
import {IncrementalSha256} from './sha256-incremental.js';

export class RockdevSharedApproachError extends Error{
  constructor(readonly code:'resource_not_found'|'resource_unavailable'|'revision_conflict'|'idempotency_conflict'|
    'invalid_geometry'|'invalid_endpoint'|'invalid_place'|'missing_owner_context'|'invalid_membership'|'dependent_approaches'|'no_change'|
    'upgrade_required',message:string){super(message);}
}
type Context=z.infer<typeof ApproachOwnerContextSchema>;
/** Original mutation plus component scope makes replayed browser/server drafts
 * agree on fork and connector identities without replacing queued requests. */
export function approachComponentIdentity(mutationId:string,scope:string):string{
  const sha=new IncrementalSha256().update(new TextEncoder().encode(`topomare.rockdev.approach-component.v1:${mutationId}:${scope}`)).digestHex();
  return `${sha.slice(0,8)}-${sha.slice(8,12)}-5${sha.slice(13,16)}-${((Number.parseInt(sha[16]!,16)&3)|8).toString(16)}${sha.slice(17,20)}-${sha.slice(20,32)}`;
}
export const approachConflict=(message:string):never=>{throw new RockdevSharedApproachError('revision_conflict',message);};
function equalRevision(actual:number,expected:number,component:string){if(actual!==expected)approachConflict(`${component} changed; compare the saved draft with its current revision`);}
function active(record:ApproachRecord){if(record.retiredAt)throw new RockdevSharedApproachError('resource_unavailable','This approach is retired');}
export function requireApproachOwnerContext(record:ApproachRecord,pathIds:readonly string[],context:readonly Context[],geometry:boolean){
  for(const pathId of pathIds){const owner=record.owners.find(o=>o.pathId===pathId);
    if(!owner||owner.retiredAt)throw new RockdevSharedApproachError('invalid_membership','The selected path is not owned by an active Sector');
    const saved=context.find(c=>c.approachId===record.approachId&&c.sectorId===owner.sectorId&&c.pathId===pathId);
    if(!saved)throw new RockdevSharedApproachError('missing_owner_context','Save editing context for each affected Sector, or fork the selected Sector path');
    equalRevision(owner.membershipRevision,saved.membershipRevision,'Sector ownership');
    if(geometry)equalRevision(record.paths.find(p=>p.pathId===pathId)!.geometryRevision,saved.geometryRevision,'Path geometry');
  }
}
export function resolveApproachPath(record:Pick<ApproachRecord,'segments'>,path:Pick<ApproachPathRecord,'segmentIds'>){
  const coordinates=joinApproachCoordinates(path.segmentIds.map(id=>{const s=record.segments.find(s=>s.segmentId===id&&!s.retiredAt);
    if(!s)throw new RockdevSharedApproachError('invalid_geometry','The complete path references a missing segment');
    return joinApproachCoordinates(s.sections.map(s=>s.coordinates));}));
  const distanceMetres=approachLength(coordinates);
  if(distanceMetres<=0||distanceMetres>100_000)throw new RockdevSharedApproachError('invalid_geometry','A complete approach must be longer than zero and at most 100 km');
  return {coordinates,distanceMetres};
}
function changedGeometry(record:ApproachRecord,path:ApproachPathRecord){
  const resolved=resolveApproachPath(record,path);
  if(canonicalJson(path.coordinates)===canonicalJson(resolved.coordinates))
    throw new RockdevSharedApproachError('no_change','The complete path geometry is unchanged');
  Object.assign(path,resolved);path.geometryRevision++;
  path.characteristics=path.characteristics.map(c=>({...c,status:c.geometryRevision===path.geometryRevision?'ACTIVE':'NEEDS_REVIEW'}));
}
export function createApproachRecord(actorUserId:string,input:z.infer<typeof ApproachCreateRequestSchema>):ApproachRecord{
  const r=ApproachCreateRequestSchema.parse(input),segments=r.segments.map(s=>({...s,revision:1}));
  const paths=r.paths.map(p=>({...p,geometryRevision:1,notesRevision:1,characteristicsRevision:1,
    ...resolveApproachPath({segments},p),characteristics:p.characteristics.map(c=>({...c,geometryRevision:1,
      status:'ACTIVE' as const,observedAt:r.observedAt,actorUserId}))}));
  return ApproachRecordSchema.parse({approachId:r.approachId,name:r.name,parkingId:r.parkingId,identityRevision:1,membershipRevision:1,
    segments,paths,owners:r.owners.map(o=>({...o,approachId:r.approachId,membershipRevision:1,preferenceTier:null,preferenceRevision:1,preferred:false}))});
}
/** Reassignment retains every saved vertex in its original order. The only
 * added geometry is an explicit connector at either endpoint. */
export function requireHistoricalApproachGeometry(record:ApproachRecord,original:readonly [number,number][]){
  if(original.length<2)throw new RockdevSharedApproachError('invalid_geometry','The historical approach needs its complete saved geometry');
  const path=record.paths[0]!;
  const same=(a:readonly number[],b:readonly number[])=>a[0]===b[0]&&a[1]===b[1];
  const offset=same(path.coordinates[0]!,original[0]!)?0:1;
  const suffix=path.coordinates.length-offset-original.length;
  if(record.paths.length!==1||suffix<0||suffix>1||
    original.some((p,i)=>!path.coordinates[offset+i]||!same(p,path.coordinates[offset+i]!))||
    record.segments.some(s=>s.sections.some(section=>section.mode!=='FREE')))
    throw new RockdevSharedApproachError('invalid_geometry','Reassignment must preserve the exact historical path with explicit Free endpoint connectors');
}
export function editApproachIdentity(current:ApproachRecord,input:z.infer<typeof ApproachIdentityPatchSchema>):ApproachRecord{
  active(current);const r=ApproachIdentityPatchSchema.parse(input),next=structuredClone(current);
  equalRevision(next.identityRevision,r.expectedIdentityRevision,'Approach identity');
  if(r.parkingId&&r.parkingId!==next.parkingId){
    requireApproachOwnerContext(current,current.paths.map(p=>p.pathId),r.ownerContext,true);
    next.parkingId=r.parkingId;
  }
  if(r.name!==undefined)next.name=r.name;
  if(next.name===current.name&&next.parkingId===current.parkingId)throw new RockdevSharedApproachError('no_change','Approach identity is unchanged');
  next.identityRevision++;return next;
}
export function editApproachSegment(current:ApproachRecord,segmentId:string,input:z.infer<typeof ApproachSegmentPatchSchema>,
  newId?:()=>string):{record:ApproachRecord;forkedSegmentId?:string}{
  active(current);const r=ApproachSegmentPatchSchema.parse(input),next=structuredClone(current),segment=next.segments.find(s=>s.segmentId===segmentId&&!s.retiredAt);
  if(!segment)throw new RockdevSharedApproachError('resource_not_found','Shared segment was not found');
  equalRevision(segment.revision,r.expectedSegmentRevision,'Shared segment');
  const using=next.paths.filter(p=>p.segmentIds.includes(segmentId)&&!p.retiredAt);
  if(r.selectedPathIds.some(id=>!using.some(p=>p.pathId===id)))throw new RockdevSharedApproachError('invalid_membership','Selected paths must use the edited segment');
  requireApproachOwnerContext(current,r.selectedPathIds,r.ownerContext,true);
  let forkedSegmentId:string|undefined;
  if(using.some(p=>!r.selectedPathIds.includes(p.pathId))){
    forkedSegmentId=newId?.()??approachComponentIdentity(r.mutationId,`fork:${current.approachId}:${segmentId}:${[...r.selectedPathIds].sort().join(',')}`);
    if(next.segments.some(s=>s.segmentId===forkedSegmentId))throw new RockdevSharedApproachError('idempotency_conflict','Fork identity already exists');
    next.segments.push({segmentId:forkedSegmentId,revision:1,sections:r.sections});
    for(const p of using.filter(p=>r.selectedPathIds.includes(p.pathId)))p.segmentIds=p.segmentIds.map(id=>id===segmentId?forkedSegmentId!:id);
  }else{segment.sections=r.sections;segment.revision++;}
  for(const p of using.filter(p=>r.selectedPathIds.includes(p.pathId)))changedGeometry(next,p);
  return {record:ApproachRecordSchema.parse(next),...(forkedSegmentId?{forkedSegmentId}:{})};
}
export function editApproachPath(current:ApproachRecord,pathId:string,actorUserId:string,input:z.infer<typeof ApproachPathPatchSchema>):ApproachRecord{
  active(current);const r=ApproachPathPatchSchema.parse(input),next=structuredClone(current),path=next.paths.find(p=>p.pathId===pathId&&!p.retiredAt);
  if(!path)throw new RockdevSharedApproachError('resource_not_found','Sector approach path was not found');
  requireApproachOwnerContext(current,[pathId],r.ownerContext,Boolean(r.geometry));
  if(r.geometry){equalRevision(path.geometryRevision,r.geometry.expectedRevision,'Path geometry');
    path.entryPointId=r.geometry.entryPointId;path.segmentIds=r.geometry.segmentIds;changedGeometry(next,path);}
  if(r.notes){equalRevision(path.notesRevision,r.notes.expectedRevision,'Path notes');path.notes=r.notes.value;path.notesRevision++;}
  if(r.characteristics){equalRevision(path.characteristicsRevision,r.characteristics.expectedRevision,'Path characteristics');
    equalRevision(path.geometryRevision,r.characteristics.expectedGeometryRevision,'Characteristic geometry basis');
    path.characteristics=r.characteristics.value.map(c=>({...c,geometryRevision:path.geometryRevision,status:'ACTIVE',observedAt:r.observedAt,actorUserId}));
    path.characteristicsRevision++;}
  return ApproachRecordSchema.parse(next);
}
export function editApproachMembership(current:ApproachRecord,actorUserId:string,input:z.infer<typeof ApproachMembershipPatchSchema>):ApproachRecord{
  active(current);const r=ApproachMembershipPatchSchema.parse(input),next=structuredClone(current);
  equalRevision(current.membershipRevision,r.expectedMembershipRevision,'Approach owner membership');
  const changed=current.owners.filter(o=>!r.owners.some(n=>n.sectorId===o.sectorId&&n.pathId===o.pathId));
  requireApproachOwnerContext(current,changed.map(o=>o.pathId),r.ownerContext,false);
  const shared=[...new Set(r.newPaths.flatMap(p=>p.segmentIds).filter(id=>current.segments.some(s=>s.segmentId===id)))];
  if(shared.length!==(r.sharedSegmentRevisions??[]).length||(r.sharedSegmentRevisions??[]).some(s=>!shared.includes(s.segmentId)))
    throw new RockdevSharedApproachError('missing_owner_context','Review the revision of every shared segment before reusing its geometry');
  for(const id of shared)equalRevision(current.segments.find(s=>s.segmentId===id)!.revision,
    r.sharedSegmentRevisions!.find(s=>s.segmentId===id)!.expectedRevision,'Shared prefix segment');
  if(r.newSegments.some(s=>next.segments.some(o=>o.segmentId===s.segmentId))||r.newPaths.some(p=>next.paths.some(o=>o.pathId===p.pathId)))
    throw new RockdevSharedApproachError('invalid_membership','New component identities must not replace existing components');
  next.segments.push(...r.newSegments.map(s=>({...s,revision:1})));
  next.paths.push(...r.newPaths.map(p=>({...p,geometryRevision:1,notesRevision:1,characteristicsRevision:1,...resolveApproachPath(next,p),
    characteristics:p.characteristics.map(c=>({...c,geometryRevision:1,status:'ACTIVE' as const,observedAt:r.observedAt,actorUserId}))})));
  next.owners=r.owners.map(o=>{const old=current.owners.find(n=>n.sectorId===o.sectorId);
    return old&&old.pathId===o.pathId?old:{...o,approachId:current.approachId,membershipRevision:(old?.membershipRevision??current.membershipRevision)+1,
      preferenceTier:old?.preferenceTier??null,preferenceRevision:old?.preferenceRevision??1,preferred:old?.preferred??false};});
  next.paths=next.paths.filter(p=>next.owners.some(o=>o.pathId===p.pathId));next.membershipRevision++;
  return ApproachRecordSchema.parse(next);
}
export function retireApproach(current:ApproachRecord,input:z.infer<typeof ApproachRetireSchema>,retiredAt:string):ApproachRecord{
  active(current);const r=ApproachRetireSchema.parse(input);
  equalRevision(current.identityRevision,r.expectedIdentityRevision,'Approach identity');equalRevision(current.membershipRevision,r.expectedMembershipRevision,'Approach owner membership');
  requireApproachOwnerContext(current,current.paths.map(p=>p.pathId),r.ownerContext,false);
  return {...structuredClone(current),retiredAt};
}

export function connectApproachEndpoint(current:ApproachRecord,selectedPathIds:readonly string[],coordinate:[number,number],end:'PARKING'|'ENTRY',
  newId:(pathId:string)=>string=()=>globalThis.crypto.randomUUID()):ApproachRecord{
  const next=structuredClone(current);
  for(const path of next.paths.filter(p=>selectedPathIds.includes(p.pathId))){
    const old=end==='PARKING'?path.coordinates[0]!:path.coordinates.at(-1)!;
    if(old[0]===coordinate[0]&&old[1]===coordinate[1])continue;
    const segmentId=newId(path.pathId),section:ApproachSection={mode:'FREE',coordinates:end==='PARKING'?[coordinate,old]:[old,coordinate]};
    if(next.segments.some(s=>s.segmentId===segmentId))throw new RockdevSharedApproachError('idempotency_conflict','Endpoint connector identity already exists');
    next.segments.push({segmentId,revision:1,sections:[section]});
    path.segmentIds=end==='PARKING'?[segmentId,...path.segmentIds]:[...path.segmentIds,segmentId];changedGeometry(next,path);
  }
  return ApproachRecordSchema.parse(next);
}
