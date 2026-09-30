import {rockdevOfflineApproachRequest,approachNetworkShardsForAnchors,
  type RockdevOfflineApproachOperation,type RockdevOfflineWorkspaceManifestV13,type ApproachRecord} from '@topomare/rockdev-contracts';
import {projectApproachOperations} from './offline-approach-drafts.js';
const refresh=()=>new Error('Save the current approach and affected Sector context before editing offline.');
/** Check only components this action changes. Other authors can edit notes or
 * preference independently; geometry edits still require every selected owner. */
export function validateOfflineApproachCapture(op:RockdevOfflineApproachOperation,w:RockdevOfflineWorkspaceManifestV13,
  earlier:readonly RockdevOfflineApproachOperation[]=[]){
  rockdevOfflineApproachRequest(op);
  const access=earlier.length?projectApproachOperations(w.access,earlier,w.snapshot.accountId):w.access,
    sectors=new Set(w.placeHierarchy.places.filter(p=>p.kind==='SECTOR').map(p=>p.placeId));
  const sector=(id:string)=>{if(!sectors.has(id))throw new Error('Save this Sector before authoring its approach offline.');};
  const parking=(id:string)=>access.parkings.find(p=>p.parkingId===id&&!p.tombstonedAt)||
    earlier.find(p=>p.kind==='APPROACH_PARKING_CREATE'&&p.parkingId===id);
  const entry=(id:string)=>access.entryPoints.find(p=>p.accessPointId===id&&!p.tombstonedAt)||
    earlier.find(p=>p.kind==='APPROACH_ENTRY_CREATE'&&p.entryPointId===id);
  const networkSections=op.kind==='APPROACH_CREATE'?op.segments.flatMap(s=>s.sections):op.kind==='APPROACH_SEGMENT'?op.sections:
    op.kind==='APPROACH_OWNERS'?op.newSegments.flatMap(s=>s.sections):[];
  for(const section of networkSections)if(section.mode==='FOLLOW'){
    const release=access.networkReleases.find(r=>r.binding.releaseId===section.network.releaseId&&r.binding.manifestSha256===section.network.manifestSha256);
    if(!release)throw new Error('Save this pinned authoring network in the encrypted workspace before capturing Follow sections offline.');
    const shards=approachNetworkShardsForAnchors(release.manifest,section.anchors);
    if(!shards.length||shards.length>256||shards.reduce((sum,s)=>sum+s.byteSize,0)>64*1024**2)
      throw new Error('This Follow section needs a smaller area with saved network coverage.');
  }
  if(op.kind==='APPROACH_PARKING_CREATE'){op.placeIds.forEach(id=>{
    if(!w.placeHierarchy.places.some(p=>p.placeId===id&&p.kind!=='BOULDER'))throw refresh();});return;}
  if(op.kind==='APPROACH_ENTRY_CREATE'){sector(op.sectorId);return;}
  if(op.kind==='APPROACH_CREATE'){
    if(!parking(op.parkingId))throw new Error('Save or create this parking before creating an offline approach.');
    for(const owner of op.owners){sector(owner.sectorId);const path=op.paths.find(p=>p.pathId===owner.pathId)!,point=entry(path.entryPointId);
      if(!point||!('sectorId' in point)||point.sectorId!==owner.sectorId)throw new Error('Each path needs its saved named Sector entry point.');}
    return;
  }
  if(op.kind==='APPROACH_PREFERENCES'){
    sector(op.sectorId);
    const saved=access.sectorPreferences.find(p=>p.sectorId===op.sectorId);
    const owned=access.approaches.filter(a=>!a.retiredAt&&a.owners.some(o=>o.sectorId===op.sectorId&&!o.retiredAt));
    if(saved?.revision!==op.expectedRevision||owned.length!==op.preferences.length||owned.some(a=>!op.preferences.some(p=>p.approachId===a.approachId)))throw refresh();
    return;
  }
  const checkContext=(a:ApproachRecord,paths:readonly string[],geometry:boolean)=>{
    if(!('ownerContext' in op))throw refresh();
    for(const id of paths){const owner=a.owners.find(o=>o.pathId===id&&!o.retiredAt),path=a.paths.find(p=>p.pathId===id&&!p.retiredAt);
      const saved=owner&&access.ownerContext.find(c=>c.approachId===a.approachId&&c.sectorId===owner.sectorId&&c.pathId===id);
      const supplied=owner&&op.ownerContext.find(c=>c.approachId===a.approachId&&c.sectorId===owner.sectorId&&c.pathId===id);
      if(!owner||!path||!saved||!supplied||saved.membershipRevision!==owner.membershipRevision||
        supplied.membershipRevision!==saved.membershipRevision||geometry&&(saved.geometryRevision!==path.geometryRevision||supplied.geometryRevision!==saved.geometryRevision))
        throw new Error('Save context for every selected Sector, or edit only a saved Sector path to fork its shared segment.');
      sector(owner.sectorId);
    }
  };
  if(op.kind==='APPROACH_PARKING_UPDATE'||op.kind==='APPROACH_ENTRY_UPDATE'||op.kind==='APPROACH_ENDPOINT_RETIRE'){
    const id=op.kind==='APPROACH_PARKING_UPDATE'?op.parkingId:op.kind==='APPROACH_ENTRY_UPDATE'?op.entryPointId:op.endpointId;
    const kind=op.kind==='APPROACH_ENDPOINT_RETIRE'?op.endpointKind:op.kind==='APPROACH_PARKING_UPDATE'?'PARKING':'ENTRY_POINT';
    const endpoint=kind==='PARKING'?access.parkings.find(p=>p.parkingId===id):access.entryPoints.find(p=>p.accessPointId===id);
    if(!endpoint||endpoint.tombstonedAt||endpoint.aggregateRevision!==op.expectedRevision)throw refresh();
    const moved=op.kind==='APPROACH_ENDPOINT_RETIRE'||endpoint.location.coordinates.some((v,i)=>
      v!==(op.kind==='APPROACH_PARKING_UPDATE'||op.kind==='APPROACH_ENTRY_UPDATE'?op.location.coordinates[i]:v));
    const relinked=op.kind==='APPROACH_PARKING_UPDATE'&&'placeIds' in endpoint&&
      JSON.stringify([...endpoint.placeIds].sort())!==JSON.stringify([...op.placeIds].sort());
    if(!moved&&!relinked)return;
    for(const approach of access.approaches.filter(a=>!a.retiredAt)){
      const paths=approach.paths.filter(p=>kind==='PARKING'?approach.parkingId===id:p.entryPointId===id).map(p=>p.pathId);
      checkContext(approach,paths,op.kind!=='APPROACH_ENDPOINT_RETIRE');
    }return;
  }
  const a=access.approaches.find(a=>a.approachId===op.approachId&&!a.retiredAt);if(!a)throw refresh();
  if(op.kind==='APPROACH_IDENTITY'){
    if(op.expectedIdentityRevision!==a.identityRevision)throw refresh();
    if(op.parkingId&&op.parkingId!==a.parkingId){if(!parking(op.parkingId))throw refresh();checkContext(a,a.paths.map(p=>p.pathId),true);}return;
  }
  if(op.kind==='APPROACH_SEGMENT'){
    const segment=a.segments.find(s=>s.segmentId===op.segmentId&&!s.retiredAt);
    if(segment?.revision!==op.expectedSegmentRevision||op.selectedPathIds.some(id=>!a.paths.some(p=>p.pathId===id&&p.segmentIds.includes(op.segmentId))))throw refresh();
    checkContext(a,op.selectedPathIds,true);return;
  }
  if(op.kind==='APPROACH_PATH'){
    const path=a.paths.find(p=>p.pathId===op.pathId&&!p.retiredAt);if(!path)throw refresh();checkContext(a,[path.pathId],Boolean(op.geometry));
    if(op.geometry&&(path.geometryRevision!==op.geometry.expectedRevision||!entry(op.geometry.entryPointId)||op.geometry.segmentIds.some(id=>!a.segments.some(s=>s.segmentId===id&&!s.retiredAt)))||
      op.notes&&path.notesRevision!==op.notes.expectedRevision||op.characteristics&&(path.characteristicsRevision!==op.characteristics.expectedRevision||
        path.geometryRevision+(op.geometry?1:0)!==op.characteristics.expectedGeometryRevision))throw refresh();return;
  }
  if(op.expectedMembershipRevision!==a.membershipRevision)throw refresh();
  if(op.kind==='APPROACH_RETIRE'){
    if(op.expectedIdentityRevision!==a.identityRevision)throw refresh();checkContext(a,a.paths.map(p=>p.pathId),false);return;
  }
  if(op.kind==='APPROACH_OWNERS'){
    const shared=[...new Set(op.newPaths.flatMap(p=>p.segmentIds).filter(id=>a.segments.some(s=>s.segmentId===id)))];
    if(shared.length!==(op.sharedSegmentRevisions??[]).length||shared.some(id=>
      op.sharedSegmentRevisions?.find(s=>s.segmentId===id)?.expectedRevision!==a.segments.find(s=>s.segmentId===id)?.revision))
      throw new Error('Save and compare every reused shared segment revision before creating its owner branch.');
    const changed=op.owners.filter(o=>!a.owners.some(old=>old.sectorId===o.sectorId&&old.pathId===o.pathId));
    for(const owner of changed){
      sector(owner.sectorId);
      const path=op.newPaths.find(p=>p.pathId===owner.pathId)??a.paths.find(p=>p.pathId===owner.pathId),point=path&&entry(path.entryPointId);
      if(!point||!('sectorId' in point)||point.sectorId!==owner.sectorId)
        throw new Error('Each added or replaced owner needs its saved named Sector entry point.');
    }
    checkContext(a,a.owners.filter(o=>!op.owners.some(n=>n.sectorId===o.sectorId&&n.pathId===o.pathId)).map(o=>o.pathId),false);
  }
}
