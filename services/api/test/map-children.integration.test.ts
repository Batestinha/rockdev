import {randomUUID} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import {RockdevPlaceService} from '../src/rockdev/place-service.js';
import type {AccessService} from '../src/access-service.js';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('bounded immediate-child hierarchy reads',()=>{
  it('pages siblings at each level without descendants, and enforces parent visibility and cursor scope',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=randomUUID(),region=randomUUID(),areas=[randomUUID(),randomUUID(),randomUUID()].sort(),sectors=[randomUUID(),randomUUID()].sort();
      const access={check:async()=>({allowed:true}),currentActor:()=>({topomareUserId:actor})} as unknown as AccessService;
      for(const [id,parent,kind,depth,lon] of [[region,null,'REGION',0,-8.5],...areas.map(id=>[id,region,'AREA',1,-8.5]),
        ...sectors.map(id=>[id,areas[0],'SECTOR',2,-8.5]),[randomUUID(),null,'REGION',0,-7.5]] as const){
        await c.query(`INSERT INTO rockdev.development_place_containers(id,kind,parent_id,depth,name,lifecycle,label_point,footprint,
          footprint_mode,grouping_mode,source_kind,created_by)
          VALUES($1,$2::rockdev.place_kind,$3,$4,$2::text,'POTENTIAL_UNVISITED',ST_SetSRID(ST_Point($5,40),4326),
            ST_MakeEnvelope($5-.005,39.995,$5+.005,40.005,4326),'AUTOMATIC','AUTOMATIC','DIRECT',$6)`,[id,kind,parent,depth,lon,actor]);
      }
      const boulder=randomUUID();
      await c.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,created_by,place_epoch,location,position_source,
        creation_origin,standalone_lifecycle,feature_kind,parent_place_id,membership_mode)
        VALUES($1,NULL,'Visible boulder','DIRECT',$2,2,ST_SetSRID(ST_Point(-8.5,40),4326),'MANUAL','DIRECT','POTENTIAL_UNVISITED','BOULDER',$3,'AUTOMATIC')`,[boulder,actor,sectors[0]]);
      await c.query('SET LOCAL ROLE rockdev_api');
      const service=new RockdevPlaceService(pool,access),bounds={west:-8.52,south:39.98,east:-8.48,north:40.02};
      const root=await service.mapChildren(actor,{...bounds,limit:1});
      expect(root.places.map(p=>p.placeId)).toEqual([region]);expect(root.nextCursor).toBeNull();
      const first=await service.mapChildren(actor,{parentPlaceId:region,...bounds,limit:1});
      expect(first.places.map(p=>p.placeId)).toEqual([areas[0]]);expect(first.nextCursor).toBeTruthy();
      const rest=await service.mapChildren(actor,{parentPlaceId:region,...bounds,limit:5,cursor:first.nextCursor});
      expect(rest.places.map(p=>p.placeId)).toEqual(areas.slice(1));expect(rest.nextCursor).toBeNull();
      await expect(service.mapChildren(actor,{parentPlaceId:areas[0],...bounds,cursor:first.nextCursor})).rejects.toMatchObject({code:'invalid_cursor'});
      await expect(service.mapChildren(actor,{parentPlaceId:region,...bounds,east:-8.47,cursor:first.nextCursor})).rejects.toMatchObject({code:'invalid_cursor'});
      expect((await service.mapChildren(actor,{parentPlaceId:areas[0]})).places.map(p=>p.placeId)).toEqual(sectors);
      expect((await service.mapChildren(actor,{parentPlaceId:sectors[0]})).places.map(p=>p.placeId)).toEqual([boulder]);
      await expect(service.mapChildren(actor,{parentPlaceId:boulder})).rejects.toMatchObject({code:'place_not_found'});
      const denied=new RockdevPlaceService(pool,{...access,check:async()=>({allowed:false})} as AccessService);
      await expect(denied.mapChildren(actor,{parentPlaceId:region})).rejects.toThrow();
      await c.query('SET LOCAL ROLE NONE');
      // Active automatic groups have derived stages. Historical archived
      // containers are tombstoned and must never be restored by this flag.
      await c.query(`UPDATE rockdev.development_place_containers SET tombstoned_at=clock_timestamp(),tombstoned_by=$2,
        tombstone_reason='automatic_area_retired',aggregate_revision=aggregate_revision+1 WHERE id=$1`,[areas[0],actor]);
      expect((await service.mapChildren(actor,{parentPlaceId:region})).places.map(p=>p.placeId)).toEqual(areas.slice(1));
      await expect(service.mapChildren(actor,{parentPlaceId:sectors[0]})).rejects.toMatchObject({code:'place_not_found'});
      await expect(service.mapChildren(actor,{parentPlaceId:sectors[0],includeArchived:true})).rejects.toMatchObject({code:'place_not_found'});
      await c.query(`INSERT INTO rockdev.product_place_quarantine(id,container_place_id,reason,provenance,quarantined_by)
        VALUES($1,$2,'Isolated hierarchy visibility test','{"fixture":true}',$3)`,[randomUUID(),areas[1],actor]);
      await expect(service.mapChildren(actor,{parentPlaceId:areas[1],includeArchived:true})).rejects.toMatchObject({code:'place_not_found'});
      expect((await service.mapChildren(actor,{parentPlaceId:region,includeArchived:true})).places.map(p=>p.placeId)).toEqual(areas.slice(2));
    });
  });
});
