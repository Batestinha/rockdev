import {describe,it,expect} from 'vitest';
import {ApproachCreateRequestSchema,RockdevOfflineApproachOperationSchema,type RockdevOfflineWorkspaceManifestV13} from '@topomare/rockdev-contracts';
import {createApproachRecord} from '../../../services/api/src/rockdev/shared-approach-model.js';
import {validateOfflineApproachCapture} from '../src/offline-approach-journal.js';
import {offlineOperationPermission} from '../src/offline-field-journal.js';
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`,observedAt='2026-09-30T00:00:00Z';
const start:[number,number]=[-9,38],fork:[number,number]=[-8.999,38],end:[number,number]=[-8.998,38];
function fixture(){
  const a=createApproachRecord(id(1),ApproachCreateRequestSchema.parse({mutationId:id(2),observedAt,approachId:id(3),parkingId:id(4),name:'Shared',
    segments:[{segmentId:id(5),sections:[{mode:'FREE',coordinates:[start,fork,end]}]}],
    paths:[{pathId:id(6),entryPointId:id(7),segmentIds:[id(5)]},{pathId:id(8),entryPointId:id(9),segmentIds:[id(5)]}],
    owners:[{sectorId:id(10),pathId:id(6)},{sectorId:id(11),pathId:id(8)}]}));
  const context=a.owners.map(o=>({approachId:a.approachId,sectorId:o.sectorId,pathId:o.pathId,geometryRevision:1,membershipRevision:1,preferenceRevision:1}));
  const workspace={schemaVersion:13,placeHierarchy:{places:a.owners.map(o=>({placeId:o.sectorId,kind:'SECTOR'}))},
    access:{approaches:[a],parkings:[{parkingId:id(4),aggregateRevision:1,location:{type:'Point',coordinates:start},placeIds:[id(10),id(11)]}],entryPoints:[{accessPointId:id(7),sectorId:id(10),aggregateRevision:1},
      {accessPointId:id(9),sectorId:id(11),aggregateRevision:1}],ownerContext:context,sectorPreferences:[{sectorId:id(10),revision:1}],networkReleases:[]}} as unknown as RockdevOfflineWorkspaceManifestV13;
  const op=RockdevOfflineApproachOperationSchema.parse({kind:'APPROACH_SEGMENT',operationId:id(12),observedAt,approachId:a.approachId,segmentId:id(5),
    expectedSegmentRevision:1,selectedPathIds:[id(6)],ownerContext:[context[0]!],sections:[{mode:'FREE',coordinates:[start,[-8.999,38.0001],end]}]});
  return {a,context,workspace,op};
}
describe('offline shared component capture',()=>{
  it('permits a selected Sector fork with saved context and preserves independent notes and preference edits',()=>{
    const f=fixture();f.workspace.access.ownerContext=f.context.slice(0,1);
    f.a.paths[0]!.notesRevision=9;f.a.owners[0]!.preferenceRevision=5;
    expect(()=>validateOfflineApproachCapture(f.op,f.workspace)).not.toThrow();
    expect(offlineOperationPermission(f.op)).toBe('rockdev.curate');
    expect(()=>validateOfflineApproachCapture({...f.op,selectedPathIds:[id(6),id(8)]} as typeof f.op,f.workspace)).toThrow('every selected Sector');
    f.a.paths[0]!.geometryRevision=2;
    expect(()=>validateOfflineApproachCapture(f.op,f.workspace)).toThrow('every selected Sector');
  });
  it('checks only the changed path component revisions and atomic complete preferences',()=>{
    const f=fixture(),path={kind:'APPROACH_PATH',operationId:id(12),observedAt,approachId:id(3),pathId:id(6),ownerContext:[f.context[0]!],notes:{expectedRevision:1,value:'Draft'}};
    const op=RockdevOfflineApproachOperationSchema.parse(path);
    expect(()=>validateOfflineApproachCapture(op,f.workspace)).not.toThrow();
    f.a.paths[0]!.notesRevision=2;expect(()=>validateOfflineApproachCapture(op,f.workspace)).toThrow('current approach');
    const preferences=RockdevOfflineApproachOperationSchema.parse({kind:'APPROACH_PREFERENCES',operationId:id(12),observedAt,sectorId:id(10),expectedRevision:1,preferences:[]});
    expect(()=>validateOfflineApproachCapture(preferences,f.workspace)).toThrow('current approach');
  });
  it('allows parking notes without other owners saved geometry but checks every owner when it moves',()=>{
    const f=fixture();f.workspace.access.ownerContext=[];
    const op=RockdevOfflineApproachOperationSchema.parse({kind:'APPROACH_PARKING_UPDATE',operationId:id(13),observedAt,
      parkingId:id(4),expectedRevision:1,name:'Parking',notes:'Independent field note',location:{type:'Point',coordinates:start},
      placeIds:[id(11),id(10)],provenance:{source:'MANUAL'},ownerContext:[]});
    expect(()=>validateOfflineApproachCapture(op,f.workspace)).not.toThrow();
    expect(()=>validateOfflineApproachCapture({...op,location:{type:'Point',coordinates:[-9.0001,38]}} as typeof op,f.workspace)).toThrow('every selected Sector');
  });
  it('changes one owner path while preserving unsaved unchanged owners, and requires the changed owner’s entry',()=>{
    const f=fixture();f.workspace.placeHierarchy.places=f.workspace.placeHierarchy.places.filter(p=>p.placeId===id(10));
    const op=RockdevOfflineApproachOperationSchema.parse({kind:'APPROACH_OWNERS',operationId:id(15),observedAt,approachId:id(3),
      expectedMembershipRevision:1,owners:[{sectorId:id(10),pathId:id(16)},{sectorId:id(11),pathId:id(8)}],ownerContext:[f.context[0]!],
      newSegments:[{segmentId:id(17),sections:[{mode:'FREE',coordinates:[start,[-8.999,38.0001],end]}]}],
      newPaths:[{pathId:id(16),entryPointId:id(7),segmentIds:[id(17)],notes:'',characteristics:[]}]});
    if(op.kind!=='APPROACH_OWNERS')throw Error('Owner fixture required');
    expect(()=>validateOfflineApproachCapture(op,f.workspace)).not.toThrow();
    expect(()=>validateOfflineApproachCapture({...op,newPaths:[{...op.newPaths[0]!,entryPointId:id(9)}]},f.workspace)).toThrow('saved named Sector entry');
    expect(()=>validateOfflineApproachCapture({...op,ownerContext:[]},f.workspace)).toThrow('every selected Sector');
  });
});
