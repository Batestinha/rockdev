import {RockdevOfflineApproachOperationSchema,canonicalJson,isRockdevOfflineApproachOperation,type ApproachRecord,type ApproachSection,
  type RockdevOfflineApproachOperation,type RockdevOfflineWorkspaceManifestV13,type ApproachCoordinate} from '@topomare/rockdev-contracts';
import {projectApproachOperation,approachJournalDrafts} from './offline-approach-drafts.js';
import type {RockdevOfflineQueueEntry} from './offline-storage.js';
import {validateOfflineApproachCapture} from './offline-approach-journal.js';
import {IncrementalSha256} from './sha256-incremental.js';

const missing=()=>new Error('The draft’s target or dependency is no longer available. Open its Sector and compare the retained draft before choosing a new target.');
const same=(a:ApproachCoordinate,b:ApproachCoordinate)=>a[0]===b[0]&&a[1]===b[1];
function exactConnectors(sections:ApproachSection[],start:ApproachCoordinate,end:ApproachCoordinate):ApproachSection[]{
  const first=sections[0]?.coordinates[0],last=sections.at(-1)?.coordinates.at(-1);if(!first||!last)throw missing();
  return [...(same(start,first)?[]:[{mode:'FREE' as const,coordinates:[start,first]}]),...sections,
    ...(same(last,end)?[]:[{mode:'FREE' as const,coordinates:[last,end]}])];
}

/** Prepare an explicit comparison. The original request and receipt stay
 * intact. Queuing creates a new operation linked to that evidence. */
export function compareOfflineApproachDraft(original:RockdevOfflineApproachOperation,w:RockdevOfflineWorkspaceManifestV13,
  selectedPathIds?:string[]) {
  const op=structuredClone(RockdevOfflineApproachOperationSchema.parse(original)),access=w.access;
  delete op.dependsOn;delete op.journalDependencies;
  const a='approachId' in op?access.approaches.find(a=>a.approachId===op.approachId&&!a.retiredAt):undefined;
  const record=():ApproachRecord=>{if(!a)throw missing();return a;};
  const context=(ids:string[],target=record())=>target.owners.filter(o=>ids.includes(o.pathId)).map(o=>{
    const saved=access.ownerContext.find(c=>c.approachId===target.approachId&&c.pathId===o.pathId);
    if(!saved)throw Error('Save context for each changed owner, or select only a saved Sector path to fork its segment.');return saved;
  });
  switch(op.kind){
    case 'APPROACH_CREATE':if(a)throw Error('This approach identity already exists. Review its current record before creating another approach.');break;
    case 'APPROACH_IDENTITY':{
      op.expectedIdentityRevision=record().identityRevision;
      op.ownerContext=op.parkingId&&op.parkingId!==record().parkingId?context(record().paths.map(p=>p.pathId)):[];break;
    }
    case 'APPROACH_SEGMENT':{
      const segment=record().segments.find(s=>s.segmentId===op.segmentId&&!s.retiredAt);if(!segment)throw missing();
      op.selectedPathIds=selectedPathIds??op.selectedPathIds;
      if(!op.selectedPathIds.length||op.selectedPathIds.some(id=>!originalSelected(original).includes(id)||
        !record().paths.some(p=>p.pathId===id&&p.segmentIds.includes(op.segmentId))))
        throw Error('The selected paths no longer use this shared segment. Compare their current geometry in the Sector editor.');
      op.expectedSegmentRevision=segment.revision;op.ownerContext=context(op.selectedPathIds);
      // Endpoint changes appear explicitly in the comparison as Free
      // connectors. Saved Follow evidence is never recomputed or redrawn.
      op.sections=exactConnectors(op.sections,segment.sections[0]!.coordinates[0]!,segment.sections.at(-1)!.coordinates.at(-1)!);break;
    }
    case 'APPROACH_PATH':{
      const path=record().paths.find(p=>p.pathId===op.pathId&&!p.retiredAt);if(!path)throw missing();op.ownerContext=context([path.pathId]);
      if(op.geometry)op.geometry.expectedRevision=path.geometryRevision;
      if(op.notes)op.notes.expectedRevision=path.notesRevision;
      if(op.characteristics){op.characteristics.expectedRevision=path.characteristicsRevision;
        op.characteristics.expectedGeometryRevision=path.geometryRevision+(op.geometry?1:0);}break;
    }
    case 'APPROACH_OWNERS':{
      op.expectedMembershipRevision=record().membershipRevision;
      op.ownerContext=context(record().owners.filter(o=>!op.owners.some(n=>n.sectorId===o.sectorId&&n.pathId===o.pathId)).map(o=>o.pathId));
      const shared=new Set(op.newPaths.flatMap(p=>p.segmentIds).filter(id=>record().segments.some(s=>s.segmentId===id)));
      op.sharedSegmentRevisions=record().segments.filter(s=>shared.has(s.segmentId)).map(s=>({segmentId:s.segmentId,expectedRevision:s.revision}));break;
    }
    case 'APPROACH_RETIRE':op.expectedIdentityRevision=record().identityRevision;op.expectedMembershipRevision=record().membershipRevision;
      op.ownerContext=context(record().paths.map(p=>p.pathId));break;
    case 'APPROACH_PREFERENCES':{
      const pref=access.sectorPreferences.find(p=>p.sectorId===op.sectorId);if(!pref)throw missing();op.expectedRevision=pref.revision;
      const owners=access.approaches.filter(a=>!a.retiredAt).flatMap(a=>a.owners.filter(o=>o.sectorId===op.sectorId&&!o.retiredAt));
      if(op.preferences.some(p=>!owners.some(o=>o.approachId===p.approachId)))
        throw Error('An approach in this saved ranking was removed. Compare the Sector’s current alternatives and choose their tiers.');
      op.preferences=owners.map(o=>({approachId:o.approachId,tier:op.preferences.find(p=>p.approachId===o.approachId)?.tier??
        (op.preferences.some(p=>p.approachId===o.approachId)?null:o.preferenceTier)}));break;
    }
    case 'APPROACH_PARKING_CREATE':if(access.parkings.some(p=>p.parkingId===op.parkingId))throw missing();break;
    case 'APPROACH_ENTRY_CREATE':if(access.entryPoints.some(p=>p.accessPointId===op.entryPointId))throw missing();break;
    case 'APPROACH_PARKING_UPDATE':case 'APPROACH_ENTRY_UPDATE':case 'APPROACH_ENDPOINT_RETIRE':{
      const id=op.kind==='APPROACH_PARKING_UPDATE'?op.parkingId:op.kind==='APPROACH_ENTRY_UPDATE'?op.entryPointId:op.endpointId,
        kind=op.kind==='APPROACH_PARKING_UPDATE'?'PARKING':op.kind==='APPROACH_ENTRY_UPDATE'?'ENTRY_POINT':op.endpointKind;
      const endpoint=kind==='PARKING'?access.parkings.find(p=>p.parkingId===id):access.entryPoints.find(p=>p.accessPointId===id);
      if(!endpoint||endpoint.tombstonedAt)throw missing();op.expectedRevision=endpoint.aggregateRevision;op.ownerContext=[];
      const moved=op.kind==='APPROACH_ENDPOINT_RETIRE'||endpoint.location.coordinates.some((v,i)=>
        v!==(op.kind==='APPROACH_PARKING_UPDATE'||op.kind==='APPROACH_ENTRY_UPDATE'?op.location.coordinates[i]:v));
      const relinked=op.kind==='APPROACH_PARKING_UPDATE'&&'placeIds' in endpoint&&
        canonicalJson([...endpoint.placeIds].sort())!==canonicalJson([...op.placeIds].sort());
      if(moved||relinked)for(const target of access.approaches.filter(a=>!a.retiredAt))op.ownerContext.push(...context(target.paths.filter(p=>
        kind==='PARKING'?target.parkingId===id:p.entryPointId===id).map(p=>p.pathId),target));break;
    }
  }
  const proposed=RockdevOfflineApproachOperationSchema.parse(op);
  validateOfflineApproachCapture(proposed,w);
  const projected=projectApproachOperation(access,proposed,w.snapshot.accountId);
  const comparisonSha256=new IncrementalSha256().update(new TextEncoder().encode(canonicalJson({
    original,proposed,stateSha256:w.snapshot.stateSha256,current:access,
  }))).digestHex();
  return {operation:proposed,access:projected,revisionKey:comparisonSha256,stateSha256:w.snapshot.stateSha256};
}
function originalSelected(op:RockdevOfflineApproachOperation){return op.kind==='APPROACH_SEGMENT'?op.selectedPathIds:[];}

type Reference={batchId:string;operationId:string};
function resultFor(entry:RockdevOfflineQueueEntry,operationId:string){return entry.receipt&&'results' in entry.receipt?
  entry.receipt.results.find(r=>'operationId' in r&&r.operationId===operationId):undefined;}

/** Recover dependencies through their retained, applied descendants. Pending
 * or failed dependencies require a separate review, never a dropped link. */
export function approachRecoveryDependencies(original:RockdevOfflineApproachOperation,source:RockdevOfflineQueueEntry,
  entries:readonly RockdevOfflineQueueEntry[]):Reference[]{
  const references=[...(original.journalDependencies??[]),...(original.dependsOn??[]).map(operationId=>({batchId:source.batch.batchId,operationId}))];
  const resolve=(reference:Reference,visited:Set<string>):Reference=>{
    const key=`${reference.batchId}:${reference.operationId}`;
    if(visited.has(key)||visited.size>=100)throw Error('This dependency chain needs review before recovery.');visited.add(key);
    const entry=entries.find(e=>e.batch.batchId===reference.batchId);
    if(entry?.batch.schemaVersion!==10||entry.batch.accountId!==('accountId' in source.batch?source.batch.accountId:'')||
      entry.batch.deviceId!==source.batch.deviceId||!entry.batch.operations.some(o=>o.operationId===reference.operationId))
      throw Error('The original dependency is unavailable on this account and device. Its draft remains retained.');
    if(resultFor(entry,reference.operationId)?.status==='APPLIED')return reference;
    const children=entries.filter(e=>e.batch.schemaVersion===10&&e.batch.recoveryOf?.batchId===reference.batchId&&
      e.batch.recoveryOf.operationId===reference.operationId&&e.batch.sequence>entry.batch.sequence)
      .sort((a,b)=>b.batch.sequence-a.batch.sequence);
    for(const child of children){const operation=child.batch.operations[0];
      if(operation&&'operationId' in operation)try{return resolve({batchId:child.batch.batchId,operationId:operation.operationId},new Set(visited));}catch{/* Try another retained descendant. */}}
    throw Error('Sync or recover this draft’s dependencies first. The original request and receipt remain available.');
  };
  const resolved=references.map(r=>resolve(r,new Set()));
  return [...new Map(resolved.map(r=>[`${r.batchId}:${r.operationId}`,r])).values()];
}

export function prepareOfflineApproachRecovery(batchId:string,operationId:string,w:RockdevOfflineWorkspaceManifestV13,
  entries:readonly RockdevOfflineQueueEntry[],selectedPathIds?:string[]){
  const source=entries.find(e=>e.batch.batchId===batchId);
  if(source?.batch.schemaVersion!==10||source.batch.accountId!==w.snapshot.accountId)
    throw Error('Unlock the account that owns this original approach draft.');
  const original=source.batch.operations.find(o=>o.operationId===operationId),result=resultFor(source,operationId);
  if(!original||!isRockdevOfflineApproachOperation(original)||!result||!['STALE','REVOKED','REJECTED'].includes(result.status))
    throw Error('This approach draft has no failed receipt to compare.');
  const projected=approachJournalDrafts(w.access,entries,w.snapshot.accountId);
  const comparison=compareOfflineApproachDraft(original,{...w,access:projected.access},selectedPathIds);
  const dependencies=approachRecoveryDependencies(original,source,entries);
  if(dependencies.length>99)throw Error('Recover a smaller dependency chain before this draft.');
  if(dependencies.length)comparison.operation.journalDependencies=dependencies;
  const revisionKey=new IncrementalSha256().update(new TextEncoder().encode(canonicalJson({
    comparison:comparison.revisionKey,dependencies,
  }))).digestHex();
  return {...comparison,revisionKey,original,current:projected.access,deviceId:source.batch.deviceId};
}
