import {randomUUID} from 'node:crypto';
import {describe,expect,it} from 'vitest';
import {RockdevPlaceService} from '../src/rockdev/place-service.js';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('search-area opportunity overview against isolated PostGIS',()=>{
  it('retains ordinary search areas at overview zooms, respecting busted visibility, bounds and limits',async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const actor=randomUUID(),places=new RockdevPlaceService(pool,{check:async()=>({allowed:true})} as never);
      await owner.query(`SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-opportunity-overview',$2::uuid)
        WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)`,['a'.repeat(64),actor]);
      const create=(name:string,longitude=-9.1)=>places.createPointProposal(actor,{kind:'SEARCH_AREA',mutationId:randomUUID(),name,
        location:{type:'Point',coordinates:[longitude,38.44]}});
      const normal=(await create('Opportunity overview')).place,busted=(await create('Busted overview')).place,
        outside=(await create('Outside overview',-8)).place;
      await places.transition(actor,busted.placeId,{mutationId:randomUUID(),expectedAggregateRevision:busted.aggregateRevision,
        lifecycle:'BUSTED',reason:'Isolated opportunity overview regression'});
      const query={west:-9.11,south:38.43,east:-9.09,north:38.45,zoom:10,limit:100,includeArchived:false,characteristicFilters:[]};
      const visible=await places.rootRegionViewport(actor,query,true);
      expect(visible.places.map(p=>p.placeId)).toContain(normal.placeId);
      expect(visible.places.map(p=>p.placeId)).not.toContain(busted.placeId);
      expect(visible.places.map(p=>p.placeId)).not.toContain(outside.placeId);
      const all=await places.rootRegionViewport(actor,{...query,includeBusted:true},true);
      expect(all.places.map(p=>p.placeId)).toEqual(expect.arrayContaining([normal.placeId,busted.placeId]));
      const bounded=await places.rootRegionViewport(actor,{...query,includeBusted:true,limit:1},true);
      expect(bounded.places).toHaveLength(1);expect(bounded.truncated).toBe(true);
      expect((await places.rootRegionViewport(actor,query)).places.every(p=>p.kind==='REGION')).toBe(true);
    });
  },60_000);
});
