import {describe,it,expect} from 'vitest';
import {ApproachCreateRequestSchema,RockdevOfflineApproachOperationSchema,approachLength,type RockdevOfflineWorkspaceManifestV13} from '@topomare/rockdev-contracts';
import {createApproachRecord} from '../../../services/api/src/rockdev/shared-approach-model.js';
import {compareOfflineApproachDraft,prepareOfflineApproachRecovery,approachRecoveryDependencies} from '../src/offline-approach-recovery.js';
import type {RockdevOfflineQueueEntry} from '../src/offline-storage.js';
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`,observedAt='2026-09-30T00:00:00Z';
const start:[number,number]=[-9,38],fork:[number,number]=[-8.999,38],end:[number,number]=[-8.998,38];
function fixture(){
 const a=createApproachRecord(id(1),ApproachCreateRequestSchema.parse({mutationId:id(2),observedAt,approachId:id(3),parkingId:id(4),name:'Shared',
   segments:[{segmentId:id(5),sections:[{mode:'FREE',coordinates:[start,fork,end]}]}],
   paths:[{pathId:id(6),entryPointId:id(7),segmentIds:[id(5)],notes:'Current note'},
     {pathId:id(8),entryPointId:id(9),segmentIds:[id(5)]}],owners:[{sectorId:id(10),pathId:id(6)},{sectorId:id(11),pathId:id(8)}]}));
 const context=a.owners.map(o=>({approachId:a.approachId,sectorId:o.sectorId,pathId:o.pathId,geometryRevision:1,membershipRevision:1,preferenceRevision:1}));
 const w={schemaVersion:13,snapshot:{accountId:id(1),stateSha256:'a'.repeat(64)},placeHierarchy:{places:a.owners.map(o=>({placeId:o.sectorId,kind:'SECTOR'}))},
   access:{approaches:[a],parkings:[{parkingId:id(4),aggregateRevision:1,location:{type:'Point',coordinates:start},placeIds:[id(10),id(11)]}],
     entryPoints:[{accessPointId:id(7),sectorId:id(10),aggregateRevision:1},{accessPointId:id(9),sectorId:id(11),aggregateRevision:1}],
     ownerContext:context,sectorPreferences:[{sectorId:id(10),revision:1}],networkReleases:[]}} as unknown as RockdevOfflineWorkspaceManifestV13;
 return {a,w,context};
}
describe('explicit approach draft comparison',()=>{
 it('compares changed components against fresh revisions without rewriting the original request',()=>{
  const {a,w,context}=fixture(),op=RockdevOfflineApproachOperationSchema.parse({kind:'APPROACH_PATH',operationId:id(12),observedAt,
    approachId:a.approachId,pathId:id(6),ownerContext:context,notes:{expectedRevision:1,value:'Device note'}});
  const original=structuredClone(op);a.paths[0]!.notesRevision=4;a.owners[0]!.preferenceTier=2;
  const compared=compareOfflineApproachDraft(op,w);expect(compared.operation).toMatchObject({operationId:id(12),notes:{expectedRevision:4,value:'Device note'}});
  expect(compared.access.approaches[0]!.paths[0]!.notes).toBe('Device note');expect(compared.access.approaches[0]!.owners[0]!.preferenceTier).toBe(2);
  expect(a.paths[0]!.notes).toBe('Current note');expect(op).toEqual(original);expect(compared.revisionKey).toMatch(/^[a-f0-9]{64}$/u);
  expect(compareOfflineApproachDraft(op,w).revisionKey).toBe(compared.revisionKey);
 });
 it('allows an explicit selected owner fork, retains excluded geometry, and shows exact Free endpoint connectors',()=>{
  const {a,w,context}=fixture(),op=RockdevOfflineApproachOperationSchema.parse({kind:'APPROACH_SEGMENT',operationId:id(13),observedAt,
    approachId:a.approachId,segmentId:id(5),expectedSegmentRevision:1,selectedPathIds:[id(6),id(8)],ownerContext:context,
    sections:[{mode:'FREE',coordinates:[start,[-8.999,38.0001],end]}]});
  a.segments[0]!.revision=3;w.placeHierarchy.places=w.placeHierarchy.places.slice(0,1);
  expect(()=>compareOfflineApproachDraft(op,w)).toThrow('Save this Sector');
  const compared=compareOfflineApproachDraft(op,w,[id(6)]);
  expect(compared.operation).toMatchObject({expectedSegmentRevision:3,selectedPathIds:[id(6)]});
  expect(compared.access.approaches[0]!.paths[1]).toEqual(a.paths[1]);
  a.segments[0]!.sections[0]!.coordinates[0]=[-9.0001,38];a.paths.forEach(p=>{p.coordinates[0]=[-9.0001,38];p.distanceMetres=approachLength(p.coordinates);});
  w.access.parkings[0]!.location.coordinates=[-9.0001,38];
  const connected=compareOfflineApproachDraft(op,w,[id(6)]).operation;
  expect(connected.kind==='APPROACH_SEGMENT'&&connected.sections[0]).toEqual({mode:'FREE',coordinates:[[-9.0001,38],start]});
  expect(()=>compareOfflineApproachDraft(op,w,[id(99)])).toThrow('no longer use');
 });
 it('binds atomic characteristics to the proposed geometry and invalidates a comparison after concurrent changes',()=>{
  const {a,w,context}=fixture();a.segments.push({segmentId:id(22),revision:1,sections:[{mode:'FREE',coordinates:[start,[-8.999,38.0001],end]}]});
  const op=RockdevOfflineApproachOperationSchema.parse({kind:'APPROACH_PATH',operationId:id(14),observedAt,
    approachId:a.approachId,pathId:id(6),ownerContext:context,
    geometry:{expectedRevision:1,entryPointId:id(7),segmentIds:[id(22)]},
    characteristics:{expectedRevision:1,expectedGeometryRevision:2,value:[{key:'APPROACH_SAFETY',valueSchemaVersion:1,value:{stars:2}}]}});
  const compared=compareOfflineApproachDraft(op,w),path=compared.access.approaches[0]!.paths[0]!;
  expect(path.geometryRevision).toBe(2);expect(path.characteristics[0]).toMatchObject({geometryRevision:2,status:'ACTIVE'});
  a.paths[1]!.notes='Concurrent excluded-path note';
  expect(compareOfflineApproachDraft(op,w).revisionKey).not.toBe(compared.revisionKey);
 });
 it('retains mixed dependency chains, requires applied dependencies, and links an applied recovery',()=>{
  const {a,w,context}=fixture(),op=RockdevOfflineApproachOperationSchema.parse({kind:'APPROACH_PATH',operationId:id(15),observedAt,
    approachId:a.approachId,pathId:id(6),ownerContext:context,notes:{expectedRevision:1,value:'Draft'},dependsOn:[id(16)]});
  const entry={batch:{schemaVersion:10,accountId:id(1),deviceId:id(17),batchId:id(18),sequence:1,operations:[
    {kind:'FIELD_PATCH',operationId:id(16)},op]},receipt:{results:[{operationId:id(16),status:'STALE'},{operationId:op.operationId,status:'REJECTED'}]}} as unknown as RockdevOfflineQueueEntry;
  expect(()=>prepareOfflineApproachRecovery(id(18),id(15),w,[entry])).toThrow('dependencies first');
  const child={batch:{schemaVersion:10,accountId:id(1),deviceId:id(17),batchId:id(19),sequence:2,
    recoveryOf:{batchId:id(18),operationId:id(16),revisionKey:'retained'},operations:[{kind:'FIELD_PATCH',operationId:id(20)}]},
    receipt:{results:[{operationId:id(20),status:'APPLIED'}]}} as unknown as RockdevOfflineQueueEntry;
  expect(approachRecoveryDependencies(op,entry,[entry,child])).toEqual([{batchId:id(19),operationId:id(20)}]);
  expect(prepareOfflineApproachRecovery(id(18),id(15),w,[entry,child]).operation).toMatchObject({journalDependencies:[{batchId:id(19),operationId:id(20)}]});
  expect(op.dependsOn).toEqual([id(16)]);expect(entry.receipt).toMatchObject({results:[{status:'STALE'},{status:'REJECTED'}]});
  const other={...child,batch:{...child.batch,deviceId:id(21)}};
  expect(()=>approachRecoveryDependencies(op,entry,[entry,other])).toThrow('dependencies first');
 });
});
