import {describe,expect,it} from 'vitest';
import {RockdevOfflineSyncBatchV9Schema,RockdevOfflineSyncBatchV10Schema,RockdevProblemDrawingStatusSchema,
  RockdevProblemCreateRequestV2Schema,RockdevProblemCreateRequestV3Schema,rockdevProblemDrawingStatus,rockdevProblemComplete,
  rockdevOfflineApproachRequest} from '../src/index.js';
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const now='2026-09-30T00:00:00Z';
const revision={revisionId:id(1),revisionNumber:2,renderedPngSha256:'a'.repeat(64),verifiedAt:now};
const batch=(operations:unknown[])=>({schemaVersion:10,contract:'topomare.rockdev.offline-sync.v10',batchId:id(2),deviceId:id(3),createdAt:now,operations});
const parking=()=>({operationId:id(4),observedAt:now,kind:'APPROACH_PARKING_CREATE',parkingId:id(5),name:'Parking',
  location:{type:'Point',coordinates:[-9,38]},placeIds:[id(6)],provenance:{source:'MANUAL'}});
describe('coordinated draft completion and offline contracts',()=>{
  it('requires text and verified pixels on the own layer, independently of optional metadata',()=>{
    const visible=rockdevProblemDrawingStatus({pending:false,revision,visiblePixels:1});
    expect(rockdevProblemComplete('Start\nFinish',visible)).toBe(true);
    expect(rockdevProblemComplete(' \n ',visible)).toBe(false);
    for(const status of [rockdevProblemDrawingStatus({pending:false,revision,visiblePixels:0}),
      rockdevProblemDrawingStatus({pending:false,revision}),rockdevProblemDrawingStatus({pending:true,revision,visiblePixels:999})])
      expect(rockdevProblemComplete('Description',status)).toBe(false);
    expect(RockdevProblemDrawingStatusSchema.safeParse({state:'VERIFIED_VISIBLE',revision:{...revision,visiblePixels:0}}).success).toBe(false);
    expect(RockdevProblemDrawingStatusSchema.safeParse({state:'PENDING',revision:{...revision,visiblePixels:9}}).success).toBe(false);
  });
  it('retains textless drafts and line breaks while keeping old create contracts strict',()=>{
    const input={mutationId:id(1),observedAt:now,description:'',characteristics:[]};
    expect(RockdevProblemCreateRequestV3Schema.parse(input).description).toBe('');
    expect(RockdevProblemCreateRequestV2Schema.safeParse(input).success).toBe(false);
    expect(RockdevProblemCreateRequestV3Schema.parse({...input,description:' Start\nFinish\n'}).description).toBe(' Start\nFinish\n');
    expect(RockdevProblemCreateRequestV3Schema.safeParse({...input,gradeValue:'6A'}).success).toBe(false);
  });
  it('preserves original operation and resource identities and strict v9 payloads',()=>{
    const op=parking(),parsed=RockdevOfflineSyncBatchV10Schema.parse(batch([op]));
    expect(parsed.operations[0]!.operationId).toBe(op.operationId);
    expect(rockdevOfflineApproachRequest(parsed.operations[0] as never)).toMatchObject({mutationId:op.operationId,parkingId:op.parkingId});
    expect(RockdevOfflineSyncBatchV9Schema.safeParse({...batch([op]),schemaVersion:9,contract:'topomare.rockdev.offline-sync.v9'}).success).toBe(false);
    expect(RockdevOfflineSyncBatchV10Schema.safeParse(batch([{...op,includeRouting:true}])).success).toBe(false);
  });
  it('validates mixed dependencies and semantic approach refinements without throwing',()=>{
    const first=parking(),field={kind:'FIELD_PATCH',operationId:id(7),observedAt:now,recordKind:'PLACE',recordId:id(6),
      fieldKey:'NAME',expectedFieldRevision:1,value:'Saved name',dependsOn:[first.operationId]};
    expect(RockdevOfflineSyncBatchV10Schema.safeParse(batch([first,field])).success).toBe(true);
    expect(RockdevOfflineSyncBatchV10Schema.safeParse(batch([field,first])).success).toBe(false);
    expect(RockdevOfflineSyncBatchV10Schema.safeParse(batch([first,{...field,value:undefined}])).success).toBe(false);
    expect(RockdevOfflineSyncBatchV10Schema.safeParse(batch([{...first,placeIds:[id(6),id(6)]}])).success).toBe(false);
    expect(RockdevOfflineSyncBatchV10Schema.safeParse(batch([{operationId:id(7),observedAt:now,kind:'APPROACH_PATH',
      approachId:id(8),pathId:id(9),ownerContext:[]}])).success).toBe(false);
  });
});
