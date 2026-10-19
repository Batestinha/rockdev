import {describe,expect,it,vi} from 'vitest';
import {RockdevPlaceService} from '../src/rockdev/place-service.js';

describe('combined written place inventory',()=>{
  it('rejects invalid inventory cursors before touching the database',async()=>{
    const service=new RockdevPlaceService({connect:vi.fn()} as never,{check:vi.fn(async()=>({allowed:true}))} as never);
    await expect(service.inventory('00000000-0000-4000-8000-000000000001',{cursor:'C:bad'}))
      .rejects.toMatchObject({code:'invalid_cursor'});
  });
  it('publishes the provenance-bearing inventory contract',async()=>{
    const actor='00000000-0000-4000-8000-000000000001',place='00000000-0000-4000-8000-000000000002';
    const client={query:vi.fn(async(sql:string)=>sql.includes('WITH available')?{rows:[{id:place,entry:{recordType:'PLACE',placeId:place,
      name:'Sector',kind:'SECTOR',source:'DIRECT',lifecycle:'POTENTIAL_UNVISITED',parentPlaceId:null,location:null,
      breadcrumbs:[],createdAt:'2026-09-18T10:00:00Z',createdById:actor,lastHumanEditAt:null,lastHumanEditorId:null}}]}:{rows:[]}),release:vi.fn()};
    const service=new RockdevPlaceService({connect:vi.fn(async()=>client)} as never,{check:vi.fn(async()=>({allowed:true}))} as never);
    const response=await service.inventory(actor,{includeCandidates:false});
    expect(response).toMatchObject({schemaVersion:2,contract:'topomare.rockdev.place-inventory.v2',
      entries:[{createdById:actor,lastHumanEditorId:null}]});
  });
});
