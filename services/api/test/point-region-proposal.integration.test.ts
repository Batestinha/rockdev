import {randomUUID} from 'node:crypto';
import {describe,expect,it} from 'vitest';
import {RockdevPlaceService} from '../src/rockdev/place-service.js';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;

describe.skipIf(!file)('retired manual Region proposals against PostgreSQL',()=>{
  it('rejects the old write without creating a group, then groups a physical place automatically',async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const actor=randomUUID(),service=new RockdevPlaceService(pool,{
        check:async()=>({allowed:true}),currentActor:()=>({topomareUserId:actor}),
      } as never);
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-retired-region-fixture',$2::uuid) WHERE NOT EXISTS (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",
        ['a'.repeat(64),actor]);
      const before=Number((await owner.query('SELECT count(*)::int n FROM rockdev.development_place_containers')).rows[0].n);
      await expect(service.createPointProposal(actor,{kind:'REGION',mutationId:randomUUID(),name:'Retired manual Region',
        location:{type:'Point',coordinates:[-9.101,38.44]}})).rejects.toMatchObject({code:'invalid_place_kind'});
      expect(Number((await owner.query('SELECT count(*)::int n FROM rockdev.development_place_containers')).rows[0].n)).toBe(before);
      const created=await service.createBoulder(actor,{mutationId:randomUUID(),name:'Physical field observation',
        parentPlaceId:null,expectedParentAggregateRevision:null,location:{type:'Point',coordinates:[-9.101,38.44]},
        positionSource:'MANUAL'});
      expect(created.place).toMatchObject({kind:'BOULDER',lifecycle:'DEVELOPMENT_STARTED',depth:3});
      expect(created.place.parentPlaceId).not.toBeNull();
      expect(Number((await owner.query('SELECT count(*)::int n FROM rockdev.development_place_containers')).rows[0].n)).toBeGreaterThan(before);
    });
  });
});
