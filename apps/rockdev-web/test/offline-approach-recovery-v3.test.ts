import {describe,expect,it} from 'vitest';
import {
  RockdevOfflineApproachContextV3Schema,RockdevOfflineApproachOperationSchema,
  type RockdevOfflineApproachOperationV11,type RockdevOfflineWorkspaceManifestV14,
} from '@topomare/rockdev-contracts';
import {projectApproachOperationV3} from '../src/offline-approach-drafts-v3.js';
import {prepareOfflineApproachRecoveryV3} from '../src/offline-approach-recovery-v3.js';
import type {RockdevOfflineQueueEntry} from '../src/offline-storage.js';

const id=(value:number)=>`00000000-0000-4000-8000-${String(value).padStart(12,'0')}`,
  observedAt='2026-10-07T12:00:00.000Z',actor=id(1),device=id(2),parkingId=id(3),approachId=id(4),pathId=id(5),
  segmentId=id(6),sectorId=id(7),entryId=id(8);

function fixture(){
  const initial=RockdevOfflineApproachContextV3Schema.parse({approaches:[],parkings:[{parkingId,name:'Trailhead',notes:'',
    location:{type:'Point',coordinates:[-9,38]},provenance:{source:'MANUAL'},placeIds:[sectorId],aggregateRevision:1,geometryRevision:1}],
    ownerContext:[],sectorPreferences:[],networkReleases:[],currentNetwork:null,snapRadiusMetres:25});
  const create:RockdevOfflineApproachOperationV11={kind:'APPROACH_CREATE',operationId:id(9),observedAt,approachId,name:'Ridge',parkingId,
    segments:[{segmentId,sections:[{mode:'FREE',coordinates:[[-9,38],[-8.999,38.001]]}]}],
    paths:[{pathId,segmentIds:[segmentId],notes:'Current note',characteristics:[]}],owners:[{sectorId,pathId}]};
  const access=projectApproachOperationV3(initial,create,actor),workspace={schemaVersion:14,
    snapshot:{accountId:actor,stateSha256:'a'.repeat(64)},placeHierarchy:{places:[{placeId:sectorId,kind:'SECTOR',name:'North'}]},access,
  } as unknown as RockdevOfflineWorkspaceManifestV14;
  return {access,workspace};
}

describe('explicit v10 to v11 approach recovery',()=>{
  it('rebases an unsubmitted path draft, links its exact legacy digest, and leaves the original bytes untouched',()=>{
    const {access,workspace}=fixture(),ownerContext=access.ownerContext;
    const original=RockdevOfflineApproachOperationSchema.parse({kind:'APPROACH_PATH',operationId:id(10),observedAt,
      approachId,pathId,ownerContext,notes:{expectedRevision:1,value:'Retained device note'}}),saved=structuredClone(original);
    access.approaches[0]!.paths[0]!.notesRevision=4;
    const entry={batch:{schemaVersion:10,contract:'topomare.rockdev.offline-sync.v10',batchId:id(11),deviceId:device,
      accountId:actor,createdAt:observedAt,operations:[original],submissionState:'NEVER_ATTEMPTED',objects:[],sequence:1}} as unknown as RockdevOfflineQueueEntry;
    const compared=prepareOfflineApproachRecoveryV3(id(11),original.operationId,workspace,[entry]);
    expect(compared.operation).toMatchObject({kind:'APPROACH_PATH',notes:{expectedRevision:4,value:'Retained device note'},
      selectedSectorIds:[sectorId],legacyRecoveryOf:{batchId:id(11),operationId:original.operationId,
        operationSha256:expect.stringMatching(/^[a-f0-9]{64}$/u),revisionKey:compared.revisionKey}});
    expect(compared.operation.operationId).toBe(original.operationId);
    expect(compared.access.approaches[0]!.paths[0]!.notes).toBe('Retained device note');
    expect(access.approaches[0]!.paths[0]!.notes).toBe('Current note');expect(original).toEqual(saved);
    expect(prepareOfflineApproachRecoveryV3(id(11),original.operationId,workspace,[entry]).revisionKey).toBe(compared.revisionKey);
  });

  it('refuses to reinterpret a retained named-entry mutation as parking or path data',()=>{
    const {workspace}=fixture(),original=RockdevOfflineApproachOperationSchema.parse({kind:'APPROACH_ENTRY_CREATE',
      operationId:id(12),observedAt,entryPointId:entryId,sectorId,name:'Old gate',notes:'',location:{type:'Point',coordinates:[-8.99,38.01]},
      provenance:{source:'MANUAL'}}),entry={batch:{schemaVersion:10,contract:'topomare.rockdev.offline-sync.v10',batchId:id(13),deviceId:device,
        accountId:actor,createdAt:observedAt,operations:[original],submissionState:'NEVER_ATTEMPTED',objects:[],sequence:1}} as unknown as RockdevOfflineQueueEntry;
    expect(()=>prepareOfflineApproachRecoveryV3(id(13),original.operationId,workspace,[entry])).toThrow('historical evidence');
  });
});
