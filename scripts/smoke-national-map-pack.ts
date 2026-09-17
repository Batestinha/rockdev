/** Explicit development smoke against the owned loopback fixture. Never accepts
 * a production database. Exercises official imagery and real native PMTiles. */
import { readFile, mkdir, writeFile, copyFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import pg from "pg";
import { RockdevMapCatalogV4Schema, UuidSchema } from "@topomare/rockdev-contracts";
import { NationalMapPackService } from "../services/api/src/rockdev/national-map-pack-service.js";
import { MapPackWorker } from "../services/map-pack-worker/src/worker.js";
import { verifyPortableV5 } from "../services/map-pack-worker/src/portable-v5.js";

const root=resolve(process.env.ROCKDEV_NATIONAL_SMOKE_ROOT??"../rockdev-map-artifacts");
const databaseFile=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
if(!databaseFile)throw new Error("Set ROCKDEV_DISCOVERY_TEST_DATABASE_FILE to the owned isolated database credential");
const url=new URL((await readFile(databaseFile,"utf8")).trim());
if(url.hostname!=="127.0.0.1"||url.port!=="55487"||url.pathname!=="/rockdev")throw new Error("Smoke requires the owned isolated discovery database");
const owner=new pg.Pool({connectionString:url.toString(),max:1});
const api=new pg.Pool({connectionString:url.toString(),options:"-c role=rockdev_api",max:2});
const workerPool=new pg.Pool({connectionString:url.toString(),options:"-c role=rockdev_map_pack_worker",max:2});
const catalog=RockdevMapCatalogV4Schema.parse(JSON.parse(await readFile(join(root,"map-catalog-v4.json"),"utf8")));
const output=join(root,"imagery-pack-smoke"),store=join(output,"store");await mkdir(store,{recursive:true});
const service=new NationalMapPackService(api,catalog);let actor=randomUUID();
const worker=new MapPackWorker(workerPool,{
  databaseUrl:url.toString(),pmtilesExecutable:resolve(process.env.ROCKDEV_NATIONAL_SMOKE_PMTILES??"../rockdev-national-artifacts/pmtiles-native"),
  nationalPython:resolve("../rockdev-national-python/bin/python"),nationalImageryScript:resolve("scripts/build-national-pack-imagery.py"),
  archiveRoot:root,
  dataRoot:store,pollMilliseconds:1000,
});
try {
  let pack;
  if(process.env.ROCKDEV_NATIONAL_SMOKE_PACK_ID) {
    const id=UuidSchema.parse(process.env.ROCKDEV_NATIONAL_SMOKE_PACK_ID);
    const row=(await owner.query("SELECT actor_user_id FROM rockdev.national_map_pack_requests WHERE id=$1",[id])).rows[0];
    if(!row)throw new Error("Retained smoke pack was not found");actor=row.actor_user_id;
    pack=await service.read(actor,id);
    await owner.query("UPDATE rockdev.national_map_pack_work SET retry_after=clock_timestamp() WHERE pack_id=$1 AND state IN ('QUEUED','BUILDING')",[id]);
  } else {
    const pending=await owner.query("SELECT pack_id FROM rockdev.national_map_pack_work WHERE state IN ('QUEUED','BUILDING') LIMIT 1");
    if(pending.rowCount)throw new Error("An isolated map-pack request is already pending; finish or explicitly resume it first");
    ({pack}=await service.create(actor,{schemaVersion:5,layerIds:[],requestId:randomUUID(),catalogVersion:catalog.catalogVersion,
      bounds:{west:-9.105,south:38.438,east:-9.088,north:38.447},maximumZoom:17,
      sourceIds:["ortofotos","arrabida-base-dem","arrabida-lidar-dem","arrabida-terrain-render"],includeRouting:false}));
  }
  console.log(JSON.stringify({packId:pack.packId,stage:"QUEUED"}));
  for(let step=0;step<20;step++) {
    await worker.runOnce();const status=await service.read(actor,pack.packId);
    console.log(JSON.stringify({step,state:status.state,completedFiles:status.completedFiles,failureCode:status.failureCode}));
    if(status.failureCode)throw new Error("National imagery smoke worker failed");
    if(status.state==="READY") {
      const verified=await verifyPortableV5(join(store,status.fileName!));
      if(verified.sha256!==status.sha256||verified.byteSize!==status.byteSize)throw new Error("Published file differs from status");
      const receipt={status,output:join(store,status.fileName!),files:verified.manifest.files,planSha256:verified.manifest.planSha256};
      await writeFile(join(output,"receipt.json"),JSON.stringify(receipt,null,2)+"\n");
      await copyFile(join(store,status.fileName!),join(root,"browser-current-pack.rockdev-map-pack"));
      await writeFile(join(root,"browser-current-pack.receipt.json"),JSON.stringify(receipt,null,2)+"\n");
      console.log(JSON.stringify({verified:true,sha256:verified.sha256,byteSize:verified.byteSize}));break;
    }
    if(step===19)throw new Error("Smoke did not complete within its stage bound");
  }
} finally {
  await api.end();await workerPool.end();await owner.end();
}
