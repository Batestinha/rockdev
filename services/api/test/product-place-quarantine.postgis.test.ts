import {randomUUID} from "node:crypto";
import {describe,expect,it} from "vitest";
import type {PoolClient} from "pg";
import type {AccessService} from "../src/access-service.js";
import {RockdevBrowseV2Service} from "../src/rockdev/browse-v2-service.js";
import {DiscoveryLearningService} from "../src/rockdev/discovery-learning-service.js";
import {reconcilePlaceGroups} from "../src/rockdev/place-grouping.js";
import {RockdevPlaceService} from "../src/rockdev/place-service.js";
import {discoveryDatabaseFixture} from "./discovery-database-fixture.js";

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;

async function boulder(client:PoolClient,actor:string,name:string,metres:number){
  const id=randomUUID();
  await client.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,created_by,place_epoch,
    location,position_source,creation_origin,standalone_lifecycle,feature_kind)
    VALUES($1,NULL,$2,'DIRECT',$3,2,ST_Project(ST_SetSRID(ST_Point(-7.5,40),4326)::geography,
      $4::double precision,pi()/2)::geometry,'MANUAL','DIRECT','POTENTIAL_UNVISITED','BOULDER')`,
  [id,name,actor,metres]);
  return id;
}

describe.skipIf(!file)("product place quarantine against isolated PostGIS",()=>{
  it("hides exact records, retires their automatic Sector, and preserves a shared legitimate Area",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const actor=randomUUID();
      await owner.query(`SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-product-quarantine',$2::uuid)
        WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)`,["a".repeat(64),actor]);
      const fixture=await boulder(owner,actor,"Quarantine fixture E2E",0);
      const legitimate=await boulder(owner,actor,"Quarantine fixture scanner result",100);
      await reconcilePlaceGroups(owner,actor,randomUUID());
      const hierarchy=(await owner.query<{id:string;sector:string;area:string}>(`SELECT boulder.id,boulder.parent_place_id sector,
        sector.parent_id area FROM rockdev.boulders boulder JOIN rockdev.development_place_containers sector
          ON sector.id=boulder.parent_place_id WHERE boulder.id=ANY($1::uuid[]) ORDER BY boulder.id`,[[fixture,legitimate]])).rows;
      const fixtureHierarchy=hierarchy.find(row=>row.id===fixture)!;
      const legitimateHierarchy=hierarchy.find(row=>row.id===legitimate)!;
      expect(fixtureHierarchy.sector).not.toBe(legitimateHierarchy.sector);
      expect(fixtureHierarchy.area).toBe(legitimateHierarchy.area);

      await owner.query(`INSERT INTO rockdev.product_place_quarantine
        (id,boulder_id,reason,provenance,quarantined_by) VALUES($1,$2,$3,$4::jsonb,$5)`,
      [randomUUID(),fixture,"Isolated E2E fixture retained outside product reads",JSON.stringify({test:true}),actor]);
      await owner.query(`INSERT INTO rockdev.product_place_quarantine
        (id,container_place_id,reason,provenance,quarantined_by) VALUES($1,$2,$3,$4::jsonb,$5)`,
      [randomUUID(),fixtureHierarchy.sector,"Disposable automatic E2E fixture Sector",JSON.stringify({test:true}),actor]);
      await owner.query("SAVEPOINT quarantine_append_only");
      await expect(owner.query("UPDATE rockdev.product_place_quarantine SET reason=reason WHERE boulder_id=$1",[fixture]))
        .rejects.toThrow(/append-only/u);
      await owner.query("ROLLBACK TO SAVEPOINT quarantine_append_only");

      await reconcilePlaceGroups(owner,actor,randomUUID());
      expect((await owner.query<{retired:boolean}>(`SELECT tombstoned_at IS NOT NULL retired
        FROM rockdev.development_place_containers WHERE id=$1`,[fixtureHierarchy.sector])).rows[0]!.retired).toBe(true);
      expect((await owner.query<{preserved:boolean}>(`SELECT tombstoned_at IS NULL preserved
        FROM rockdev.development_place_containers WHERE id=$1`,[fixtureHierarchy.area])).rows[0]!.preserved).toBe(true);
      expect((await owner.query("SELECT 1 FROM rockdev.boulders WHERE id=$1",[fixture])).rowCount).toBe(1);

      const fixtureObject=randomUUID(),legitimateObject=randomUUID();
      await owner.query(`INSERT INTO rockdev.discovery_objects(id,boulder_id,initial_kind,location,footprint) VALUES
        ($1,$2,'BOULDER',ST_SetSRID(ST_Point(-7.5,40),4326),ST_MakeEnvelope(-7.5001,39.9999,-7.4999,40.0001,4326)),
        ($3,$4,'BOULDER',ST_SetSRID(ST_Point(-7.499,40),4326),ST_MakeEnvelope(-7.4991,39.9999,-7.4989,40.0001,4326))`,
      [fixtureObject,fixture,legitimateObject,legitimate]);
      const fixtureObservation=randomUUID(),legitimateObservation=randomUUID();
      await owner.query(`INSERT INTO rockdev.discovery_observations
        (id,object_id,revision,actor_user_id,request_sha256,observation,presence,method,observed_at) VALUES
        ($1,$2,1,$5,$6,$7::jsonb,'PRESENT','FIELD',clock_timestamp()),
        ($3,$4,1,$5,$6,$7::jsonb,'PRESENT','FIELD',clock_timestamp())`,
      [fixtureObservation,fixtureObject,legitimateObservation,legitimateObject,actor,"b".repeat(64),JSON.stringify({kind:"BOULDER"})]);
      expect((await owner.query("SELECT 1 FROM rockdev.discovery_use_feedback WHERE object_id=$1",[fixtureObject])).rowCount).toBe(0);
      expect((await owner.query("SELECT 1 FROM rockdev.discovery_use_feedback WHERE object_id=$1",[legitimateObject])).rowCount).toBe(1);
      await owner.query(`INSERT INTO rockdev.discovery_use_feedback(object_id,observation_id,state,detail)
        VALUES($1,$2,'APPLIED','retained historical fixture evidence')`,[fixtureObject,fixtureObservation]);
      await owner.query("UPDATE rockdev.discovery_use_feedback SET state='APPLIED' WHERE object_id=$1",[legitimateObject]);
      for(const [objectId,observationId,fullyReviewed,metres] of [
        [fixtureObject,fixtureObservation,true,0],[legitimateObject,legitimateObservation,false,100],
      ] as const){
        const sceneId=randomUUID(),spatialGroup=`quarantine-scene-${metres}`;
        const scene={sceneId,areaId:spatialGroup,spatialGroup,partition:"TRAIN",modality:"LIDAR",sourceId:"fixture-source",
          sourceSha256:"c".repeat(64),annotationSha256:"d".repeat(64),
          raster:{key:`quarantine/${sceneId}.tif`,sha256:"e".repeat(64),byteSize:100,mediaType:"image/tiff"},
          window:{column:0,row:0,width:16,height:16},fullyReviewed:false,reviewedRegions:[],annotations:[]};
        const registration={scene,nativeCrs:"EPSG:3763",transform:[1,0,0,0,-1,16],
          bounds:{type:"Polygon",coordinates:[[[-7.51,39.99],[-7.49,39.99],[-7.49,40.01],[-7.51,40.01],[-7.51,39.99]]]}};
        await owner.query(`INSERT INTO rockdev.discovery_scenes
          (id,source_sha256,modality,spatial_group,partition,registration,registration_sha256,bounds)
          VALUES($1,$2,'LIDAR',$3,'TRAIN',$4::jsonb,$5,ST_MakeEnvelope(-7.51,39.99,-7.49,40.01,4326))`,
        [sceneId,"c".repeat(64),spatialGroup,JSON.stringify(registration),"f".repeat(64)]);
        await owner.query(`INSERT INTO rockdev.discovery_scene_annotations
          (id,scene_id,revision,request_sha256,annotations,actor_user_id) VALUES($1,$2,1,$3,$4::jsonb,$5)`,
        [randomUUID(),sceneId,"a".repeat(64),JSON.stringify({fullyReviewed,reviewedRegions:[],annotations:[{
          observationId,objectId,revision:1,kind:"BOULDER",presence:true,box:[0,0,2,2],
        }]}),actor]);
      }

      await owner.query("SET LOCAL ROLE rockdev_api");
      const access={check:async()=>({allowed:true}),currentActor:()=>({topomareUserId:actor})} as unknown as AccessService;
      const places=new RockdevPlaceService(pool,access),browse=new RockdevBrowseV2Service(pool);
      const learning=new DiscoveryLearningService(pool);
      await expect(places.detail(actor,fixture)).rejects.toMatchObject({code:"place_not_found"});
      expect((await places.browseV3(actor,"SEARCH",{q:"Quarantine fixture",includeArchived:true,includeBusted:true,limit:100}))
        .places.map(place=>place.placeId)).toEqual([legitimate]);
      expect((await places.inventory(actor,{q:"Quarantine fixture",includeCandidates:false,includeArchived:true}))
        .entries.map(entry=>entry.recordType==="PLACE"?entry.placeId:null)).toEqual([legitimate]);
      expect((await browse.page({q:"Quarantine fixture",mode:"FLAT",sort:"PATH_ASC",archive:"ALL",includeBusted:true,limit:100}))
        .nodes.filter(node=>node.placeId).map(node=>node.placeId)).toContain(legitimate);
      expect((await browse.page({q:"Quarantine fixture",mode:"FLAT",sort:"PATH_ASC",archive:"ALL",includeBusted:true,limit:100}))
        .nodes.some(node=>node.placeId===fixture)).toBe(false);
      expect((await places.viewport(actor,{west:-7.6,south:39.9,east:-7.3,north:40.1,zoom:20,limit:100,
        includeArchived:true,includeBusted:true,characteristicFilters:[]},true)).places.map(place=>place.placeId))
        .not.toContain(fixture);
      const overview=await places.rootRegionViewport(actor,{west:-32.5,south:28.5,east:-5.2,north:43,
        zoom:12.60469,limit:100,includeArchived:true,includeBusted:true,characteristicFilters:[]});
      expect(overview.places.length).toBeGreaterThan(0);
      expect(overview.places.every(place=>place.kind==="REGION")).toBe(true);
      const evidence=await learning.evidence();
      expect(evidence.delivery).toEqual({
        APPLIED:1,WAITING_SOURCE:0,NEAR_CANDIDATE:0,HELD_OUT:0,UNUSABLE:0,
      });
      expect(evidence.classes.find(item=>item.kind==="BOULDER")?.partitions.TRAIN)
        .toEqual({positiveObjects:1,negativeObjects:0,geographicAreas:1});
      expect(evidence.classes.find(item=>item.kind==="LOW_CLIFF")?.partitions.TRAIN)
        .toEqual({positiveObjects:0,negativeObjects:0,geographicAreas:0});
      expect(await owner.query("SELECT 1 WHERE rockdev.product_place_is_quarantined(NULL,$1)",[legitimate]))
        .toMatchObject({rowCount:0});
    });
  },60_000);
});
