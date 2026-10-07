import {describe,expect,it} from 'vitest';
import {RockdevOfflineApproachOperationV11Schema,RockdevOfflineSyncBatchV10Schema,RockdevOfflineSyncBatchV11Schema,
  parseRockdevRetainedFieldJournalV11,rockdevOfflineApproachRequestV11} from '../src/index.js';
const id=(value:number)=>`00000000-0000-4000-8000-${String(value).padStart(12,'0')}`;
const observedAt='2026-10-07T00:00:00Z';
describe('offline entry-free access v11',()=>{
  it('retains exact v3 Sector/path scope without admitting entry-point operations',()=>{
    const operation=RockdevOfflineApproachOperationV11Schema.parse({kind:'APPROACH_CREATE',operationId:id(1),observedAt,
      approachId:id(2),name:'Offline approach',parkingId:id(3),segments:[{segmentId:id(4),sections:[{mode:'FREE',coordinates:[[-9,38],[-8.9,38.1]]}]}],
      paths:[{pathId:id(5),segmentIds:[id(4)],notes:'',characteristics:[]}],owners:[{sectorId:id(6),pathId:id(5)}]});
    expect(rockdevOfflineApproachRequestV11(operation)).toMatchObject({mutationId:id(1),approachId:id(2)});
    expect(RockdevOfflineApproachOperationV11Schema.safeParse({...operation,kind:'APPROACH_ENTRY_CREATE',entryPointId:id(7)}).success).toBe(false);
    const batch=RockdevOfflineSyncBatchV11Schema.parse({schemaVersion:11,contract:'topomare.rockdev.offline-sync.v11',
      batchId:id(8),deviceId:id(9),createdAt:observedAt,operations:[operation]});
    expect(parseRockdevRetainedFieldJournalV11(batch).schemaVersion).toBe(11);
  });
  it('keeps an issued v10 journal in its original contract instead of interpreting it as v11',()=>{
    const operation={kind:'APPROACH_ENTRY_CREATE' as const,operationId:id(10),observedAt,entryPointId:id(11),sectorId:id(12),name:'Old entry',
      location:{type:'Point' as const,coordinates:[-9,38] as [number,number]},provenance:{source:'MANUAL' as const}};
    const batch=RockdevOfflineSyncBatchV10Schema.parse({schemaVersion:10,contract:'topomare.rockdev.offline-sync.v10',
      batchId:id(13),deviceId:id(14),createdAt:observedAt,operations:[operation]});
    const retained=parseRockdevRetainedFieldJournalV11(batch);
    expect(retained.schemaVersion).toBe(10);expect(retained.operations[0]).toEqual(operation);
    expect(RockdevOfflineSyncBatchV11Schema.safeParse({...batch,schemaVersion:11,contract:'topomare.rockdev.offline-sync.v11'}).success).toBe(false);
  });
});
