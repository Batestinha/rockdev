/** Explicit, read-only upstream smoke; automated tests use fixtures instead. */
import {readFile,mkdir,writeFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import {join,resolve} from "node:path";
import sharp from "sharp";
import {RockdevMapCatalogV4Schema} from "@topomare/rockdev-contracts";
import {NationalTileService,wmsRequest,reprojectWms} from "../services/api/src/rockdev/national-tile-service.js";
const catalogPath=resolve(process.argv[2]!),output=resolve(process.argv[3]!);
if(![4,5].includes(process.argv.length)||catalogPath==="/"||output==="/")throw new Error("usage: smoke-national-map-providers.ts /absolute/deployed-catalog.json /absolute/output [/absolute/archive-root]");
const raw=JSON.parse(await readFile(catalogPath,"utf8"));
const catalog=RockdevMapCatalogV4Schema.parse(raw);
const imagery=catalog.sources.find(source=>source.sourceId==='ortofotos'&&source.kind==='XYZ_RASTER'&&'mosaic' in source&&source.mosaic);
if(!imagery)throw new Error('National orthophoto source is unavailable');
await mkdir(output,{recursive:true,mode:0o700});
const service=new NationalTileService(catalog,{get:async()=>undefined,put:async()=>{}},{...(process.argv[4]?{archiveRoot:resolve(process.argv[4])}:{})});
const tile=(longitude:number,latitude:number,z:number)=>({z,x:Math.floor((longitude+180)/360*2**z),y:Math.floor((1-Math.asinh(Math.tan(latitude*Math.PI/180))/Math.PI)/2*2**z)});
const results:unknown[]=[];
for(const [name,longitude,latitude] of [["porto",-8.61,41.15],["arrabida",-9.05,38.5],["madeira",-16.92,32.66],["azores",-25.67,37.74]] as const) {
  const coordinate=tile(longitude,latitude,17);
  const started=performance.now();
  try {
    const delivery=await service.browserTile(imagery.sourceId,imagery.sourceVersion,coordinate.z,coordinate.x,coordinate.y),bytes=delivery.bytes;
    const decoded=await sharp(bytes,{limitInputPixels:256*256,failOn:'error'}).ensureAlpha().raw().toBuffer({resolveWithObject:true});
    if(decoded.info.width!==256||decoded.info.height!==256)throw Error('invalid decoded dimensions');
    const visiblePixels=decoded.data.reduce((count,n,i)=>count+(i%4===3&&n>0?1:0),0);
    if(!visiblePixels)throw Error('no usable imagery at the probe location');
    await writeFile(join(output,`${name}.png`),bytes);
    const result={name,...coordinate,complete:delivery.complete,visiblePixels,elapsedMs:Math.round(performance.now()-started),decoded:decoded.info,byteSize:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex"),checkedAt:new Date().toISOString(),status:"RECEIVED"};
    results.push(result);process.stdout.write(JSON.stringify(result)+"\n");
  } catch(error){const result={name,status:"FAILED",elapsedMs:Math.round(performance.now()-started),providerHealth:service.providerHealth(),reason:error instanceof Error?error.message:"unknown"};results.push(result);process.stdout.write(JSON.stringify(result)+"\n");}
}
// Probe the same declared provider directly, so delivery-code failures can be
// distinguished from transport failures. Run this command on host and in the
// deployed operator image, setting ROCKDEV_PROVIDER_PROBE_CONTEXT accordingly.
const source=catalog.coverage.find(s=>s.territory==='MAINLAND'&&s.product==='ORTHOPHOTO'&&s.online);
if(source?.online) {
  const t=tile(-8.61,41.15,17),url=wmsRequest(source.online,t.z,t.x,t.y),started=performance.now();
  try {
    const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(15000)});
    if(!response.ok)throw Error(`HTTP ${response.status}`);
    const chunks:Uint8Array[]=[];let size=0;
    if(!response.body)throw Error('empty response');
    for await(const chunk of response.body as unknown as AsyncIterable<Uint8Array>){size+=chunk.length;if(size>8*1024**2)throw Error('response too large');chunks.push(chunk);}
    await reprojectWms(Buffer.concat(chunks),source.online.spatialReference,t.z,t.x,t.y);
    results.push({name:'dgt-direct',endpoint:source.online.baseUrl,status:'RECEIVED',elapsedMs:Math.round(performance.now()-started),decoded:true});
  }catch(error) {
    results.push({name:'dgt-direct',endpoint:source.online.baseUrl,status:'FAILED',elapsedMs:Math.round(performance.now()-started),
      reason:error instanceof Error?error.message:'unknown',transportCode:(error as {cause?:{code?:string}}).cause?.code??null});
  }
}
await writeFile(join(output,"provider-smoke.json"),JSON.stringify({catalogVersion:catalog.catalogVersion,context:process.env.ROCKDEV_PROVIDER_PROBE_CONTEXT??'unspecified',results},null,2)+"\n");
if(results.some(r=>(r as {status:string}).status==="FAILED"))process.exitCode=1;
