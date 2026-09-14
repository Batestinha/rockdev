/** Explicit development smoke against the owned loopback fixture. Never accepts
 * a production database. Exercises official imagery and real native PMTiles. */
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import pg from "pg";
import { RockdevMapCatalogV4Schema, UuidSchema } from "@topomare/rockdev-contracts";
import { NationalMapPackService } from "../services/api/src/rockdev/national-map-pack-service.js";
import { MapPackWorker } from "../services/map-pack-worker/src/worker.js";
import { verifyPortableV3 } from "../services/map-pack-worker/src/portable-v3.js";

const root=resolve(process.env.ROCKDEV_NATIONAL_SMOKE_ROOT??"../rockdev-national-artifacts");
const url=new URL((await readFile(join(root,"test-database-url"),"utf8")).trim());
if(url.hostname!=="127.0.0.1"||url.port!=="55437"||url.pathname!=="/rockdev")throw new Error("Smoke requires the owned isolated national database");
const owner=new pg.Pool({connectionString:url.toString(),max:1});
const api=new pg.Pool({connectionString:url.toString(),options:"-c role=rockdev_api",max:2});
const workerPool=new pg.Pool({connectionString:url.toString(),options:"-c role=rockdev_map_pack_worker",max:2});
const catalog=RockdevMapCatalogV4Schema.parse(JSON.parse(await readFile(join(root,"national-map/catalog.json"),"utf8")));
const output=join(root,"imagery-pack-smoke"),store=join(output,"store");await mkdir(store,{recursive:true});
const service=new NationalMapPackService(api,catalog);let actor=randomUUID();
const worker=new MapPackWorker(workerPool,{
  databaseUrl:url.toString(),nationalPacksEnabled:true,pmtilesExecutable:join(root,"pmtiles-native"),
  nationalPython:resolve("../rockdev-national-python/bin/python"),nationalImageryScript:resolve("scripts/build-national-pack-imagery.py"),
  masterArchive:join(root,"national-map/artifacts/arrabida-ortofotos-2025-v2.pmtiles"),
  expectedImagerySourceId:"arrabida-ortofotos-2025",expectedImagerySourceVersion:"dgt-ortofotos-2025-webp95-z8-19-v2",
  minimumZoom:8,dataRoot:store,pollMilliseconds:1000,
});
let deferred:{pack_id:string;retry_after:Date}[]=[];
try {
  deferred=(await owner.query("SELECT pack_id,retry_after FROM rockdev.national_map_pack_work WHERE state IN ('QUEUED','BUILDING')")).rows;
  await owner.query("UPDATE rockdev.national_map_pack_work SET retry_after=clock_timestamp()+interval '1 day' WHERE state IN ('QUEUED','BUILDING')");
  let pack;
  if(process.env.ROCKDEV_NATIONAL_SMOKE_PACK_ID) {
    const id=UuidSchema.parse(process.env.ROCKDEV_NATIONAL_SMOKE_PACK_ID);
    const row=(await owner.query("SELECT actor_user_id FROM rockdev.national_map_pack_requests WHERE id=$1",[id])).rows[0];
    if(!row)throw new Error("Retained smoke pack was not found");actor=row.actor_user_id;
    pack=await service.read(actor,id);
    await owner.query("UPDATE rockdev.national_map_pack_work SET retry_after=clock_timestamp() WHERE pack_id=$1 AND state IN ('QUEUED','BUILDING')",[id]);
  } else ({pack}=await service.create(actor,{schemaVersion:3,requestId:randomUUID(),catalogVersion:catalog.catalogVersion,
    bounds:{west:-8.617,south:41.142,east:-8.611,north:41.148},maximumZoom:15,sourceIds:["ortofotos"],includeRouting:false}));
  console.log(JSON.stringify({packId:pack.packId,stage:"QUEUED"}));
  for(let step=0;step<20;step++) {
    await worker.runOnce();const status=await service.read(actor,pack.packId);
    console.log(JSON.stringify({step,state:status.state,completedFiles:status.completedFiles,failureCode:status.failureCode}));
    if(status.failureCode)throw new Error("National imagery smoke worker failed");
    if(status.state==="READY") {
      const verified=await verifyPortableV3(join(store,status.fileName!));
      if(verified.sha256!==status.sha256||verified.byteSize!==status.byteSize)throw new Error("Published file differs from status");
      const receipt={status,output:join(store,status.fileName!),files:verified.manifest.files,planSha256:verified.manifest.planSha256};
      await writeFile(join(output,"receipt.json"),JSON.stringify(receipt,null,2)+"\n");
      console.log(JSON.stringify({verified:true,sha256:verified.sha256,byteSize:verified.byteSize}));break;
    }
    if(step===19)throw new Error("Smoke did not complete within its stage bound");
  }
} finally {
  for(const row of deferred)await owner.query("UPDATE rockdev.national_map_pack_work SET retry_after=$2 WHERE pack_id=$1 AND state IN ('QUEUED','BUILDING')",[row.pack_id,row.retry_after]);
  await api.end();await workerPool.end();await owner.end();
}
