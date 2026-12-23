import {randomUUID} from "node:crypto";
import {describe,expect,it} from "vitest";
import {RockdevBrowseV2Service} from "../src/rockdev/browse-v2-service.js";
import {RockdevPlaceService} from "../src/rockdev/place-service.js";
import {GeographicSearchService} from "../src/rockdev/geographic-search-service.js";
import {discoveryDatabaseFixture} from "./discovery-database-fixture.js";

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)("busted visibility against isolated PostGIS",()=>{
  it("filters before paging and map limits, and supports explicit inclusion and Busted-only searches",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const actor=randomUUID(),ids=Array.from({length:4},()=>randomUUID());
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'busted-visibility',$2::uuid) WHERE NOT EXISTS (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",["a".repeat(64),actor]);
      for(const [index,id] of ids.entries())await owner.query(`INSERT INTO rockdev.boulders
        (id,site_id,name,source_kind,created_by,place_epoch,location,position_source,creation_origin,standalone_lifecycle,feature_kind)
        VALUES($1,NULL,$2,'DIRECT',$3,2,ST_SetSRID(ST_Point(-8.5,40),4326),'MANUAL','DIRECT',$4,'BOULDER')`,
        [id,`Visibility fixture ${index}`,actor,index%2===0?"BUSTED":"POTENTIAL_UNVISITED"]);
      await owner.query("SET LOCAL ROLE rockdev_api");
      const browse=new RockdevBrowseV2Service(pool);
      const places=new RockdevPlaceService(pool,{check:async()=>({allowed:true})} as never);
      const query={q:"Visibility fixture",kind:"BOULDER",mode:"FLAT",limit:1};
      const first=await browse.page(query);
      expect(first.nodes.map(node=>node.placeId)).toEqual([ids[1]]);
      const second=await browse.page({...query,cursor:first.nextCursor});
      expect(second.nodes.map(node=>node.placeId)).toEqual([ids[3]]);
      expect(second.nextCursor).toBeNull();
      expect((await browse.page({...query,limit:100,includeBusted:"true"})).nodes.map(node=>node.placeId)).toEqual(ids);
      expect((await browse.page({...query,limit:100,includeBusted:"false"})).nodes.map(node=>node.placeId)).toEqual([ids[1],ids[3]]);
      expect((await browse.page({...query,limit:100,stage:"BUSTED"})).nodes.map(node=>node.placeId)).toEqual([ids[0],ids[2]]);
      await expect(browse.page({...query,cursor:first.nextCursor,includeBusted:true})).rejects.toMatchObject({code:"invalid_cursor"});

      const searchQuery={q:query.q,kind:"BOULDER",limit:1};
      const searchFirst=await places.browseV3(actor,"SEARCH",searchQuery);
      expect(searchFirst.places.map(place=>place.placeId)).toEqual([ids[1]]);
      const searchNext=await places.browseV3(actor,"SEARCH",{...searchQuery,cursor:searchFirst.nextCursor});
      expect(searchNext.places.map(place=>place.placeId)).toEqual([ids[3]]);
      expect(searchNext.nextCursor).toBeNull();
      const search=new GeographicSearchService(pool,places);
      const shown=await search.searchV6(actor,{...searchQuery,scope:"ROCKDEV",includeBusted:true,limit:100});
      expect(shown.rockdev.entries.map(entry=>entry.place.placeId)).toEqual(ids);
      expect((await search.searchV6(actor,{...searchQuery,scope:"ROCKDEV",lifecycle:"BUSTED",limit:100}))
        .rockdev.entries.map(entry=>entry.place.placeId)).toEqual([ids[0],ids[2]]);

      const viewport={west:-8.6,south:39.9,east:-8.4,north:40.1,zoom:20,limit:1};
      expect((await places.viewport(actor,viewport,true)).places.map(place=>place.placeId)).toEqual([ids[1]]);
      expect((await places.viewport(actor,{...viewport,limit:100},true)).places.map(place=>place.placeId)).toEqual([ids[1],ids[3]]);
      expect((await places.viewport(actor,{...viewport,limit:100,includeBusted:true},true)).places.map(place=>place.placeId)).toEqual(ids);
    });
  },60_000);
});
