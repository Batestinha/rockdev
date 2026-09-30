import {describe,expect,it} from 'vitest';
import {ApproachCreateRequestSchema,ApproachSegmentPatchSchema,RockdevOfflineApproachOperationSchema,rockdevOfflineApproachRequest,editApproachSegment,
  createApproachRecord,type RockdevOfflineApproachContext} from '@topomare/rockdev-contracts';
import {projectApproachOperation,projectApproachOperations,approachJournalDrafts} from '../src/offline-approach-drafts.js';
import type {RockdevOfflineQueueEntry} from '../src/offline-storage.js';
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`,observedAt='2026-09-30T00:00:00Z';
function fixture(){
  const coordinates:[number,number][]=[[-9,38],[-8.999,38],[-8.998,38]];
  const record=createApproachRecord(id(1),ApproachCreateRequestSchema.parse({approachId:id(2),mutationId:id(3),observedAt,
    name:'Shared',parkingId:id(4),segments:[{segmentId:id(5),sections:[{mode:'FREE',coordinates}]}],
    paths:[{pathId:id(6),entryPointId:id(7),segmentIds:[id(5)]},{pathId:id(8),entryPointId:id(9),segmentIds:[id(5)]}],
    owners:[{sectorId:id(10),pathId:id(6)},{sectorId:id(11),pathId:id(8)}]}));
  const access:RockdevOfflineApproachContext={approaches:[record],parkings:[{parkingId:id(4),name:'Parking',
    location:{type:'Point',coordinates:coordinates[0]!},provenance:{source:'MANUAL'},placeIds:[id(10),id(11)],aggregateRevision:1,geometryRevision:1}],
    entryPoints:[7,9].map((n,i)=>({accessPointId:id(n),sectorId:id(10+i),name:'Named entry',location:{type:'Point' as const,coordinates:coordinates.at(-1)!},
      provenance:{source:'MANUAL' as const},aggregateRevision:1,geometryRevision:1})),
    ownerContext:record.owners.map(o=>({approachId:record.approachId,sectorId:o.sectorId,pathId:o.pathId,geometryRevision:1,membershipRevision:1,preferenceRevision:1})),
    sectorPreferences:[{sectorId:id(10),revision:1},{sectorId:id(11),revision:1}],networkReleases:[],currentNetwork:null,snapRadiusMetres:25};
  const op=RockdevOfflineApproachOperationSchema.parse({kind:'APPROACH_SEGMENT',approachId:id(2),segmentId:id(5),operationId:id(12),observedAt,
    expectedSegmentRevision:1,selectedPathIds:[id(6)],sections:[{mode:'FREE',coordinates:[coordinates[0],[-8.999,38.0001],coordinates.at(-1)]}],ownerContext:[access.ownerContext[0]]});
  return {access,op};
}
describe('retained approach draft previews',()=>{
  it('uses the same deterministic fork as server replay and retains excluded owner geometry',()=>{
    const {access,op}=fixture();if(op.kind!=='APPROACH_SEGMENT')throw Error('fixture');
    const projected=projectApproachOperation(access,op,id(1)),server=editApproachSegment(access.approaches[0]!,op.segmentId,
      ApproachSegmentPatchSchema.parse(rockdevOfflineApproachRequest(op)));
    // Strict wire requests omit journal metadata.
    expect(projected.approaches[0]!.paths[1]).toEqual(access.approaches[0]!.paths[1]);
    expect(projected.approaches[0]!.segments.at(-1)?.segmentId).toBe(server.forkedSegmentId);
    expect(projectApproachOperation(access,op,id(1))).toEqual(projected);
    expect(access.approaches[0]!.paths[0]!.geometryRevision).toBe(1);
    const note=RockdevOfflineApproachOperationSchema.parse({kind:'APPROACH_PATH',operationId:id(13),observedAt,approachId:id(2),pathId:id(6),
      ownerContext:projected.ownerContext,notes:{expectedRevision:1,value:'Draft after fork'}});
    const combined=projectApproachOperations(access,[op,note],id(1));
    expect(combined.approaches[0]!.paths[0]).toMatchObject({geometryRevision:2,notesRevision:2,notes:'Draft after fork'});
  });
  it('survives queue reload and retains a conflicting draft without applying it to the baseline',()=>{
    const {access,op}=fixture(),entry={batch:{schemaVersion:10,contract:'topomare.rockdev.offline-sync.v10',batchId:id(20),deviceId:id(21),accountId:id(1),
      sequence:1,createdAt:observedAt,operations:[op],objects:[],submissionState:'NEVER_ATTEMPTED'},attempts:0,earlierAttemptsUnknown:false,
      submissionState:'NEVER_ATTEMPTED'} as RockdevOfflineQueueEntry;
    const restored=approachJournalDrafts(access,JSON.parse(JSON.stringify([entry])) as RockdevOfflineQueueEntry[],id(1));
    expect(restored.retained).toHaveLength(1);expect(restored.issues).toEqual([]);
    access.approaches[0]!.paths[0]!.geometryRevision=2;
    const conflict=approachJournalDrafts(access,[entry],id(1));
    expect(conflict.issues).toHaveLength(1);expect(conflict.access).toEqual(access);expect(entry.batch.operations[0]).toEqual(op);
    expect(approachJournalDrafts(access,[entry],id(99)).retained).toEqual([]);
  });
});
