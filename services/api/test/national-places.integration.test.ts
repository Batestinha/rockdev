import {randomUUID} from "node:crypto";
import {describe,it,expect} from "vitest";
import {discoveryDatabaseFixture} from "./discovery-database-fixture.js";
import {RockdevPlaceService} from "../src/rockdev/place-service.js";
import type {AccessService} from "../src/access-service.js";
import {RockdevPromotionService} from "../src/rockdev/promotion-service.js";
import type {RockdevCatalogProposalSubmitter} from "../src/rockdev/catalog-proposal-boundary.js";

const file=process.env.ROCKDEV_NATIONAL_TEST_DATABASE_FILE;
describe.skipIf(!file)("national places (isolated PostgreSQL)",()=>{
  it("creates, browses and reviews a physical place under automatic groups while guarding Catalog snapshots",async()=>{
    await discoveryDatabaseFixture(file!,async(_owner,pool)=>{
    const actor=randomUUID();const access={currentActor:()=>({topomareUserId:actor}),check:async()=>({allowed:true})} as unknown as AccessService;
    const places=new RockdevPlaceService(pool,access);
      // This database belongs to this fixture; production activation is separate.
      await pool.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-national-fixture',$2::uuid) WHERE NOT EXISTS (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",["a".repeat(64),actor]);
      const before=Number((await pool.query("SELECT count(*) AS n FROM rockdev.development_place_containers")).rows[0].n);
      const request={mutationId:randomUUID(),name:`National root ${actor}`,parentPlaceId:null,expectedParentAggregateRevision:null,
        location:{type:"Point" as const,coordinates:[-25.5,37.8] as [number,number]},positionSource:"MANUAL" as const};
      const created=await places.createBoulder(actor,request);
      expect(created.place).toMatchObject({kind:"BOULDER",depth:3,lifecycle:"POTENTIAL_UNVISITED"});
      expect(created.place.parentPlaceId).not.toBeNull();
      expect((await places.createBoulder(actor,request)).replayed).toBe(true);
      expect(Number((await pool.query("SELECT count(*) AS n FROM rockdev.development_place_containers")).rows[0].n)).toBeGreaterThan(before);
      const tree=await places.tree(actor,{maximumDepth:3,includeArchived:false,limit:5000,characteristicFilters:[]});
      expect(tree.places.some(p=>p.placeId===created.place.placeId)).toBe(true);
      const viewport=await places.viewport(actor,{west:-25.51,south:37.79,east:-25.49,north:37.81,zoom:20});
      expect(viewport.places.some(p=>p.placeId===created.place.placeId)).toBe(true);
      expect((await places.browse(actor,"SEARCH",{q:request.name})).places.some(p=>p.placeId===created.place.placeId)).toBe(true);
      const detail=await places.detail(actor,created.place.placeId);
      expect(detail.capabilities.lifecycle.transport).toBe("DIRECT");
      const transition={mutationId:randomUUID(),expectedAggregateRevision:created.place.aggregateRevision,lifecycle:"BUSTED" as const,reason:"Isolated field visit"};
      const reviewed=await places.transition(actor,created.place.placeId,transition);
      expect(reviewed.place.lifecycle).toBe("BUSTED");
      expect((await places.transition(actor,created.place.placeId,transition)).replayed).toBe(true);
      const promotion=new RockdevPromotionService(pool,access,{} as RockdevCatalogProposalSubmitter);
      await expect(promotion.createPlaceSnapshot(actor,{mutationId:randomUUID(),selectedPlaceId:created.place.placeId,
        expectedAggregateRevision:reviewed.place.aggregateRevision,visibility:"MEMBERS"}))
        .rejects.toMatchObject({code:'snapshot_not_ready'});
      await expect(places.createPointProposal(actor,{kind:"SECTOR",mutationId:randomUUID(),name:`Retired manual Sector ${actor}`,
        parentPlaceId:null,expectedParentAggregateRevision:null,location:request.location})).rejects.toThrow(/retired/);
    });
  });
});
