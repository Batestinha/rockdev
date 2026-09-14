import {readFile} from "node:fs/promises";
import {randomUUID} from "node:crypto";
import pg from "pg";
import {describe,it,expect} from "vitest";
import {RockdevPlaceService} from "../src/rockdev/place-service.js";
import type {AccessService} from "../src/access-service.js";
import {RockdevPromotionService} from "../src/rockdev/promotion-service.js";
import type {RockdevCatalogProposalSubmitter} from "../src/rockdev/catalog-proposal-boundary.js";

const file=process.env.ROCKDEV_NATIONAL_TEST_DATABASE_FILE;
describe.skipIf(!file)("standalone national places (isolated PostgreSQL)",()=>{
  it("creates, browses, edits, transitions and snapshots roots without generating parent containers",async()=>{
    const url=new URL((await readFile(file!,"utf8")).trim());
    if(url.hostname!=="127.0.0.1"||!["55437", "55487"].includes(url.port)||url.pathname!=="/rockdev")throw new Error("requires the isolated national test database");
    const pool=new pg.Pool({connectionString:url.toString(),max:2});
    const actor=randomUUID();const access={currentActor:()=>({topomareUserId:actor}),check:async()=>({allowed:true})} as unknown as AccessService;
    const places=new RockdevPlaceService(pool,access);
    try {
      // This database belongs to this fixture; production activation is separate.
      await pool.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-national-fixture',$2::uuid) WHERE NOT EXISTS (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",["a".repeat(64),actor]);
      const before=Number((await pool.query("SELECT count(*) AS n FROM rockdev.development_place_containers")).rows[0].n);
      const request={mutationId:randomUUID(),name:`National root ${actor}`,parentPlaceId:null,expectedParentAggregateRevision:null,
        location:{type:"Point" as const,coordinates:[-25.5,37.8] as [number,number]},positionSource:"MANUAL" as const};
      const created=await places.createBoulder(actor,request);
      expect(created.place).toMatchObject({kind:"BOULDER",parentPlaceId:null,depth:0,lifecycle:"POTENTIAL_UNVISITED"});
      expect((await places.createBoulder(actor,request)).replayed).toBe(true);
      expect(Number((await pool.query("SELECT count(*) AS n FROM rockdev.development_place_containers")).rows[0].n)).toBe(before);
      const tree=await places.tree(actor,{maximumDepth:0,includeArchived:false,limit:5000});
      expect(tree.places.some(p=>p.placeId===created.place.placeId)).toBe(true);
      const viewport=await places.viewport(actor,{west:-31.7,south:29.5,east:-6,north:42.4,zoom:10});
      expect(viewport.places.some(p=>p.placeId===created.place.placeId)).toBe(true);
      expect((await places.browse(actor,"CHILDREN",{})).places.some(p=>p.placeId===created.place.placeId)).toBe(true);
      const detail=await places.detail(actor,created.place.placeId);
      expect(detail.capabilities.lifecycle.transport).toBe("DIRECT");
      const transition={mutationId:randomUUID(),expectedAggregateRevision:1,lifecycle:"SCOUTED" as const,reason:"Isolated field visit"};
      expect((await places.transition(actor,created.place.placeId,transition)).place.lifecycle).toBe("SCOUTED");
      expect((await places.transition(actor,created.place.placeId,transition)).replayed).toBe(true);
      const promotion=new RockdevPromotionService(pool,access,{} as RockdevCatalogProposalSubmitter);
      const snapshot=await promotion.createPlaceSnapshot(actor,{mutationId:randomUUID(),selectedPlaceId:created.place.placeId,
        expectedAggregateRevision:2,visibility:"MEMBERS"},3);
      expect(snapshot.schemaVersion).toBe(3);
      expect((await promotion.readPlaceSnapshot(actor,snapshot.snapshotId,3)).snapshotSha256).toBe(snapshot.snapshotSha256);
      await expect(promotion.readPlaceSnapshot(actor,snapshot.snapshotId,2)).rejects.toMatchObject({code:"snapshot_not_ready"});
      expect(snapshot.subtree.find(p=>p.placeId===created.place.placeId)?.parentPlaceId).toBe(null);
      const group=await places.createPointProposal(actor,{kind:"SECTOR",mutationId:randomUUID(),name:`Standalone Sector ${actor}`,
        parentPlaceId:null,expectedParentAggregateRevision:null,location:request.location});
      expect(group.place).toMatchObject({kind:"SECTOR",parentPlaceId:null,depth:0});
      const child=await places.createBoulder(actor,{...request,mutationId:randomUUID(),parentPlaceId:group.place.placeId,expectedParentAggregateRevision:1});
      expect(child.place).toMatchObject({parentPlaceId:group.place.placeId,depth:1});
    } finally {await pool.end();}
  });
});
