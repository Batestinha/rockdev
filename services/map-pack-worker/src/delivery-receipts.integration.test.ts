import {randomUUID} from "node:crypto";
import {mkdtemp,readFile,rename,rm,stat,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {describe,it,expect} from "vitest";
import {canonicalJson,RockdevMapCatalogV3Schema} from "@topomare/rockdev-contracts";
import {planNationalMapPack,mapDigest} from "@topomare/rockdev-map-delivery";
import {nationalMapCatalog} from "../../../scripts/tests/national-map-catalog-fixture.js";
import {emptyMapLayers,emptyScanCoverage} from "../../../scripts/tests/map-layer-fixture.js";
import {discoveryDatabaseFixture} from "../../api/test/discovery-database-fixture.js";
import {NationalMapPackWorker} from "./national-worker.js";
import {buildPortableV5,verifyPortableV5} from "./portable-v5.js";
import type {MapPackWorkerConfig} from "./config.js";

const file=process.env.ROCKDEV_NATIONAL_TEST_DATABASE_FILE;
describe.skipIf(!file)("verified map delivery PostgreSQL receipts",()=>{
  it("retains READY work, grants only verified bundle reads, and retains one immutable delivery receipt",async()=>{
    await discoveryDatabaseFixture(file!,async owner=>{
      await owner.query(await readFile(new URL("../../../db/migrations/227_verified_map_pack_delivery.sql",import.meta.url),"utf8"));
      const root=await mkdtemp(join(tmpdir(),"rockdev-delivery-"));
      try{
        const catalog=nationalMapCatalog(RockdevMapCatalogV3Schema.parse(JSON.parse(await readFile(
          new URL("../../../scripts/tests/current-geospatial-fixture.json",import.meta.url),"utf8")).catalog));
        const geography={snapshotId:"isolated-delivery",sourceUrl:"https://example.test/portugal.pbf",sourceSha256:"c".repeat(64),
          snapshotAt:"2026-09-13T20:21:20.000Z",license:"ODbL-1.0" as const,attribution:"Isolated test",
          territories:["MAINLAND","MADEIRA","AZORES"] as ("MAINLAND"|"MADEIRA"|"AZORES")[]};
        await owner.query(`INSERT INTO rockdev.geographic_search_snapshots(snapshot_id,source_url,source_sha256,snapshot_at,license,attribution,coverage,entry_count,active)
          VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,300,true)`,[geography.snapshotId,geography.sourceUrl,geography.sourceSha256,
          geography.snapshotAt,geography.license,geography.attribution,JSON.stringify({state:"READY",territories:geography.territories,
            counts:{MAINLAND:100,MADEIRA:100,AZORES:100}})]);
        const request={schemaVersion:5 as const,requestId:randomUUID(),catalogVersion:catalog.catalogVersion,
          bounds:{west:-8.63,south:41.14,east:-8.61,north:41.16},maximumZoom:15,sourceIds:["portugal-vector"],includeRouting:false,layerIds:[]};
        const plan=planNationalMapPack(catalog,request,randomUUID(),new Date().toISOString(),geography,emptyMapLayers,emptyScanCoverage);
        const paths=[];
        for(const [i,entry] of plan.files.entries()){
          const path=join(root,String(i));let bytes:Buffer;
          if(entry.kind==="GEOGRAPHIC_SEARCH")bytes=Buffer.from(canonicalJson({schemaVersion:5,
            contract:"topomare.rockdev.geographic-search-pack.v5",snapshot:geography,bounds:request.bounds,entries:[]}));
          else{bytes=Buffer.alloc(256,i+1);bytes.write("PMTiles");bytes[7]=3;bytes.writeBigUInt64LE(127n,8);bytes.writeBigUInt64LE(1n,16);
            bytes.writeBigUInt64LE(128n,56);bytes.writeBigUInt64LE(128n,64);bytes[100]=entry.minimumZoom!;bytes[101]=entry.maximumZoom!;}
          await writeFile(path,bytes,{mode:0o600});paths.push(path);
        }
        const output=join(root,"bundle.part");await buildPortableV5(plan,paths,output,16*1024**2);
        const verified=await verifyPortableV5(output),fileName=`rockdev-portugal-${verified.sha256}.rockdev-map-pack`;
        await rename(output,join(root,fileName));
        await owner.query(`INSERT INTO rockdev.national_map_pack_requests(id,request_id,actor_user_id,request_sha256,plan,plan_sha256)
          VALUES($1,$2,$3,$4,$5::jsonb,$6)`,[plan.packId,request.requestId,randomUUID(),mapDigest(request),JSON.stringify(plan),mapDigest(plan)]);
        for(const [ordinal,entry] of verified.manifest.files.entries())await owner.query(
          "INSERT INTO rockdev.national_map_pack_file_receipts(pack_id,ordinal,sha256,byte_size) VALUES($1,$2,$3,$4)",
          [plan.packId,ordinal,entry.sha256,entry.byteSize]);
        await owner.query(`INSERT INTO rockdev.national_map_pack_publications(pack_id,manifest,manifest_sha256,sha256,byte_size,file_name)
          VALUES($1,$2::jsonb,$3,$4,$5,$6)`,[plan.packId,JSON.stringify(verified.manifest),verified.manifest.manifestSha256,verified.sha256,verified.byteSize,fileName]);
        await owner.query("INSERT INTO rockdev.national_map_pack_work(pack_id,state,completed_files) VALUES($1,'READY',$2)",[plan.packId,plan.files.length]);
        const before=(await owner.query("SELECT to_jsonb(work) value FROM rockdev.national_map_pack_work work WHERE pack_id=$1",[plan.packId])).rows[0].value;
        const worker=new NationalMapPackWorker({dataRoot:root} as MapPackWorkerConfig);
        await owner.query("SET LOCAL ROLE rockdev_map_pack_worker");
        expect(await worker.step(owner)).toBe(true);
        expect(await worker.step(owner)).toBe(false);
        await owner.query("RESET ROLE");
        expect((await owner.query("SELECT to_jsonb(work) value FROM rockdev.national_map_pack_work work WHERE pack_id=$1",[plan.packId])).rows[0].value).toEqual(before);
        expect((await stat(join(root,fileName))).mode&0o777).toBe(0o640);
        expect((await stat(paths[0]!)).mode&0o777).toBe(0o600);
        const detail={sha256:verified.sha256,byteSize:verified.byteSize,mode:"0640"};
        expect((await owner.query("SELECT detail FROM rockdev.national_map_pack_events WHERE pack_id=$1 AND event='DELIVERY_READY'",[plan.packId])).rows).toEqual([{detail}]);
        // The same retained receipt is safe if a process stops before the READY update.
        await owner.query(`INSERT INTO rockdev.national_map_pack_events(pack_id,event,detail) VALUES($1,'DELIVERY_READY',$2::jsonb)
          ON CONFLICT (pack_id) WHERE event='DELIVERY_READY' DO NOTHING`,[plan.packId,JSON.stringify(detail)]);
        expect((await owner.query("SELECT count(*) FROM rockdev.national_map_pack_events WHERE pack_id=$1 AND event='DELIVERY_READY'",[plan.packId])).rows[0].count).toBe("1");
        await owner.query("SAVEPOINT immutable_delivery");
        await expect(owner.query("UPDATE rockdev.national_map_pack_events SET detail='{}' WHERE pack_id=$1 AND event='DELIVERY_READY'",[plan.packId])).rejects.toThrow("evidence is immutable");
        await owner.query("ROLLBACK TO SAVEPOINT immutable_delivery");
        await owner.query("SAVEPOINT terminal_build");
        await expect(owner.query("UPDATE rockdev.national_map_pack_work SET state='BUILDING' WHERE pack_id=$1",[plan.packId])).rejects.toThrow("terminal states are retained");
        await owner.query("ROLLBACK TO SAVEPOINT terminal_build");
      }finally{await rm(root,{recursive:true,force:true});}
    });
  });
});
