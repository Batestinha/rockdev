import {describe,expect,it} from 'vitest';
import {ApproachCreateRequestSchema,createApproachRecord,requireHistoricalApproachGeometry,
  RockdevOfflineSyncBatchV10Schema,RockdevOfflineSyncBatchV9Schema,rockdevOfflineApproachRequest,
  type ApproachCoordinate} from '../src/index.js';
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const original:ApproachCoordinate[]=[[-9,38],[-8.999,38.001],[-8.998,38.002]];
const create=(coordinates:ApproachCoordinate[])=>({mutationId:id(1),observedAt:'2026-10-01T00:00:00Z',approachId:id(2),name:'Retained approach',parkingId:id(3),
  legacyRoute:{routeId:id(2),expectedRevision:4},segments:[{segmentId:id(4),sections:[{mode:'FREE' as const,coordinates}]}],
  paths:[{pathId:id(5),entryPointId:id(6),segmentIds:[id(4)],notes:'Original notes',characteristics:[]}],owners:[{sectorId:id(7),pathId:id(5)}]});
describe('explicit historical Sector reassignment',()=>{
  it('retains every saved vertex and allows only explicit endpoint connectors',()=>{
    for(const coordinates of [original,[[-9.001,38] as ApproachCoordinate,...original],
      [...original,[-8.997,38.003] as ApproachCoordinate],[[-9.001,38] as ApproachCoordinate,...original,[-8.997,38.003] as ApproachCoordinate]]){
      const record=createApproachRecord(id(8),create(coordinates));
      expect(()=>requireHistoricalApproachGeometry(record,original)).not.toThrow();
      expect(record.owners[0]!.preferenceTier).toBeNull();
    }
    for(const coordinates of [[original[0]!,original[2]!],[original[0]!,[-8.999,38.0011] as ApproachCoordinate,original[2]!],
      [original[0]!,[-8.9995,38.0005] as ApproachCoordinate,...original.slice(1)],
      [[-9.002,38] as ApproachCoordinate,[-9.001,38] as ApproachCoordinate,...original]])
      expect(()=>requireHistoricalApproachGeometry(createApproachRecord(id(8),create(coordinates)),original)).toThrow('exact historical path');
  });
  it('requires the original identity and one explicit owner',()=>{
    const input=create(original);expect(ApproachCreateRequestSchema.safeParse(input).success).toBe(true);
    expect(ApproachCreateRequestSchema.safeParse({...input,approachId:id(9)}).success).toBe(false);
    expect(ApproachCreateRequestSchema.safeParse({...input,paths:[...input.paths,{...input.paths[0]!,pathId:id(10)}],
      owners:[...input.owners,{sectorId:id(11),pathId:id(10)}]}).success).toBe(false);
  });
  it('keeps original mutation and source revision bindings in v10 without widening v9',()=>{
    const {mutationId,...fields}=create(original),operation={...fields,kind:'APPROACH_CREATE',operationId:mutationId};
    const batch={schemaVersion:10,contract:'topomare.rockdev.offline-sync.v10',batchId:id(20),deviceId:id(21),createdAt:fields.observedAt,operations:[operation]};
    const parsed=RockdevOfflineSyncBatchV10Schema.parse(batch);
    expect(rockdevOfflineApproachRequest(parsed.operations[0] as never)).toEqual(create(original));
    expect(RockdevOfflineSyncBatchV9Schema.safeParse({...batch,schemaVersion:9,contract:'topomare.rockdev.offline-sync.v9'}).success).toBe(false);
  });
});
