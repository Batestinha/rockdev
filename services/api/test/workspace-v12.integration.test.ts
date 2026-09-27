import {randomUUID} from "node:crypto";
import {readFile} from "node:fs/promises";
import pg from "pg";
import {describe,expect,it} from "vitest";
import {RockdevMapCatalogV3Schema} from "@topomare/rockdev-contracts";
import {nationalMapCatalog} from "../../../scripts/tests/national-map-catalog-fixture.js";
import {RockdevPlaceService} from "../src/rockdev/place-service.js";
import {CollaborationService} from "../src/rockdev/collaboration-service.js";
import {RockdevOfflineFieldService} from "../src/rockdev/offline-field-service.js";
import type {AccessService} from "../src/access-service.js";
import type {DatabasePool} from "../src/database.js";

const file=process.env.ROCKDEV_NATIONAL_TEST_DATABASE_FILE;
describe.skipIf(!file)("workspace v12 transaction consistency",()=>{
  it("reads a coherent baseline when another connection commits a field during export",async()=>{
    const url=new URL((await readFile(file!,"utf8")).trim());
    const allowedPorts=["55487","55488",process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_PORT];
    if(url.hostname!=="127.0.0.1"||!allowedPorts.includes(url.port)||url.pathname!=="/rockdev")
      throw new Error("Dedicated isolated PostgreSQL fixture required");
    const pool=new pg.Pool({connectionString:url.toString(),max:4});
    const actor=randomUUID(),access={check:async()=>({allowed:true})} as unknown as AccessService;
    try{
      const place=(await new RockdevPlaceService(pool,access).createBoulder(actor,{mutationId:randomUUID(),
        name:"Snapshot baseline",parentPlaceId:null,expectedParentAggregateRevision:null,featureKind:"BOULDER",
        location:{type:"Point",coordinates:[-9,38]},positionSource:"MANUAL"})).place;
      const catalog=nationalMapCatalog(RockdevMapCatalogV3Schema.parse(JSON.parse(await readFile(
        new URL("../../../scripts/tests/current-geospatial-fixture.json",import.meta.url),"utf8")).catalog));
      let interleaved=false;
      const snapshotPool={connect:async()=>{
        const client=await pool.connect();
        const query=client.query.bind(client);
        const wrappedQuery=async(sql:string,parameters?:unknown[])=>{
          if(!interleaved&&sql.includes("SELECT record_kind,record_id,field_key,revision")){
            interleaved=true;
            await new CollaborationService(pool).mutateOffline(actor,{mutationId:randomUUID(),recordKind:"PLACE",
              recordId:place.placeId,fieldKey:"NAME",expectedFieldRevision:1,value:"Concurrent committed name"});
          }
          return query(sql,parameters);
        };
        return {query:wrappedQuery,release:()=>client.release()};
      }} as unknown as DatabasePool;
      const snapshot=await new RockdevOfflineFieldService(snapshotPool,access,catalog).nationalWorkspaceManifestV12(actor);
      expect(interleaved).toBe(true);
      expect(snapshot.placeHierarchy.places.find(item=>item.placeId===place.placeId)?.name).toBe("Snapshot baseline");
      expect(snapshot.fieldRevisions.find(item=>item.recordId===place.placeId&&item.fieldKey==="NAME")?.revision).toBe(1);
      const current=await new RockdevOfflineFieldService(pool,access,catalog).nationalWorkspaceManifestV12(actor);
      expect(current.placeHierarchy.places.find(item=>item.placeId===place.placeId)?.name).toBe("Concurrent committed name");
      expect(current.fieldRevisions.find(item=>item.recordId===place.placeId&&item.fieldKey==="NAME")?.revision).toBe(2);
    }finally{await pool.end();}
  },30_000);
});
