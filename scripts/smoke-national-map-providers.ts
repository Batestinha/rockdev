/** Explicit, read-only upstream smoke; automated tests use fixtures instead. */
import {readFile,mkdir,writeFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import {join,resolve} from "node:path";
import {PMTiles} from "pmtiles";
import {RockdevMapCatalogV3Schema} from "@topomare/rockdev-contracts";
import {nationalMapCatalog} from "../services/api/src/rockdev/national-map-catalog.js";
import {NationalTileService} from "../services/api/src/rockdev/national-tile-service.js";
const catalogPath=resolve(process.argv[2]!),output=resolve(process.argv[3]!);
if(process.argv.length!==4||catalogPath==="/"||output==="/")throw new Error("usage: smoke-national-map-providers.ts /absolute/legacy-catalog.json /absolute/output");
const catalog=nationalMapCatalog(RockdevMapCatalogV3Schema.parse(JSON.parse(await readFile(catalogPath,"utf8"))));
await mkdir(output,{recursive:true,mode:0o700});
const service=new NationalTileService(catalog,{get:async()=>undefined,put:async()=>{}});
const tile=(longitude:number,latitude:number,z:number)=>({z,x:Math.floor((longitude+180)/360*2**z),y:Math.floor((1-Math.asinh(Math.tan(latitude*Math.PI/180))/Math.PI)/2*2**z)});
const results:unknown[]=[];
for(const [name,longitude,latitude] of [["porto",-8.61,41.15],["madeira",-16.92,32.66]] as const) {
  const coordinate=tile(longitude,latitude,17);
  try {
    const bytes=await service.tile("ortofotos",catalog.catalogVersion,coordinate.z,coordinate.x,coordinate.y);
    await writeFile(join(output,`${name}.png`),bytes);
    const result={name,...coordinate,byteSize:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex"),checkedAt:new Date().toISOString(),status:"RECEIVED"};
    results.push(result);process.stdout.write(JSON.stringify(result)+"\n");
  } catch(error){const result={name,status:"FAILED",reason:error instanceof Error?error.message:"unknown"};results.push(result);process.stdout.write(JSON.stringify(result)+"\n");}
}
const vectorSource=catalog.sources.find(s=>s.role==="VECTOR_BASEMAP"&&"archiveUrl" in s)!;
if(!("archiveUrl" in vectorSource))throw new Error("No national vector binding");
const vector=new PMTiles(vectorSource.archiveUrl);
for(const [name,longitude,latitude] of [["mainland",-8.61,41.15],["madeira",-16.92,32.66],["azores",-25.67,37.74]] as const) {
  const coordinate=tile(longitude,latitude,10),sample=await vector.getZxy(coordinate.z,coordinate.x,coordinate.y);
  if(!sample?.data.byteLength)throw new Error(`National vector coverage missing for ${name}`);
  const result={name,product:"VECTOR",...coordinate,byteSize:sample.data.byteLength,sha256:createHash("sha256").update(Buffer.from(sample.data)).digest("hex"),status:"RECEIVED"};
  results.push(result);process.stdout.write(JSON.stringify(result)+"\n");
}
await writeFile(join(output,"provider-smoke.json"),JSON.stringify({catalogVersion:catalog.catalogVersion,results},null,2)+"\n");
if(results.some(r=>(r as {status:string}).status==="FAILED"))process.exitCode=1;
