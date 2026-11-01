export * from './geology-vector.js';
import { createHash,randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, rename, statfs, unlink } from "node:fs/promises";
import { basename, join } from "node:path";
import sharp from "sharp";
export * from './lneg-composite.js';
import { PMTiles } from "pmtiles";
import { canonicalJson, coverageAtTile, boundsIntersect, polygonBounds, tileBounds,compareOrthophotoQuality,ORTHOPHOTO_SELECTION_POLICY,
  type ResolvedImagerySource,type RockdevCoverageV4, type RockdevGeoJsonArea, type RockdevNationalMapCatalog } from "@topomare/rockdev-contracts";
import type { Pool as DatabasePool } from "pg";

const SIZE=256, MAX_BYTES=8*1024*1024, GIB=1024**3;
const ALLOWED_HOSTS=new Set(["cartografia.dgterritorio.gov.pt","geoportal-irig.madeira.gov.pt","ambiente.azores.gov.pt"]);
export class NationalTileError extends Error {
  constructor(readonly code:string, readonly status:number,readonly diagnostics?:ImageryTileDiagnostics) { super(code); }
}
export interface TileCache { get(key:string):Promise<Buffer|undefined>; put(key:string,data:Buffer):Promise<void> }
export interface TileDelivery { bytes:Buffer; complete:boolean;diagnostics?:ImageryTileDiagnostics;resolvedSources?:ResolvedImagerySource[] }
export type ImageryNoDataReason='outside_reviewed_coverage'|'subpixel_coverage'|'unsupported_scale';
export type ImageryNoDataNotice={sourceId:string;sourceVersion:string;reason:ImageryNoDataReason};
export interface ImageryTileDiagnostics {
  policy:typeof ORTHOPHOTO_SELECTION_POLICY;tile:[number,number,number];localPublicationRevision:string|null;
  failures:{sourceId:string;sourceVersion:string;reason:string}[];contributions:string[];retryAfterSeconds:number|null;
  notices?:ImageryNoDataNotice[];
}
export function imageryDiagnosticsHeader(diagnostics:ImageryTileDiagnostics):string {
  const safe=(value:string)=>value.replace(/[^A-Za-z0-9._:-]/gu,'_').slice(0,160);
  const bounded={...diagnostics,failures:diagnostics.failures.slice(0,8).map(f=>({sourceId:safe(f.sourceId),sourceVersion:safe(f.sourceVersion),reason:safe(f.reason)})),
    ...(diagnostics.notices?{notices:diagnostics.notices.slice(0,8).map(f=>({sourceId:safe(f.sourceId),sourceVersion:safe(f.sourceVersion),reason:f.reason}))}:{}),
    contributions:diagnostics.contributions.slice(0,8).map(safe),truncated:diagnostics.failures.length>8||diagnostics.contributions.length>8||(diagnostics.notices?.length??0)>8};
  let result=encodeURIComponent(JSON.stringify(bounded));
  while(result.length>3500&&(bounded.failures.length||bounded.contributions.length||bounded.notices?.length)){
    bounded.truncated=true;if(bounded.notices?.length)bounded.notices.pop();else if(bounded.contributions.length)bounded.contributions.pop();else bounded.failures.pop();result=encodeURIComponent(JSON.stringify(bounded));
  }
  return result;
}
export interface PublishedImageryCandidate {
  sourceId:string;sourceVersion:string;resolutionMetres:number|null;acquiredAt:string|null;
  coverage:RockdevGeoJsonArea;pixels:()=>Promise<Buffer|undefined>;
}
export interface PublishedImageryProvider {
  candidates(revision:string,z:number,x:number,y:number):Promise<PublishedImageryCandidate[]>;
}
type ImageryCandidate=PublishedImageryCandidate&{local:boolean;origin:ResolvedImagerySource['origin'];unsupportedScale?:boolean;delivery:()=>Promise<TileDelivery|undefined>};
export interface TileExtent {west:number;south:number;east:number;north:number}
export class NationalTileCache implements TileCache {
  private touching=false;
  private readonly touches=new Map<string,number>();
  constructor(private readonly pool:DatabasePool, private readonly root:string, private readonly maximumBytes=128*GIB,
    /** Fraction of the filesystem kept free; tests on shared runners pass 0. */ private readonly reserveFraction=0.2) {}
  async get(key:string):Promise<Buffer|undefined> {
    if (!/^[a-f0-9]{64}$/u.test(key)) throw new Error("invalid cache key");
    let handle;
    try {
      handle=await open(join(this.root,key),constants.O_RDONLY|constants.O_NOFOLLOW);
      const metadata=await handle.stat();
      if (!metadata.isFile() || metadata.size<1 || metadata.size>MAX_BYTES) throw new Error("invalid cached tile");
      const data=await handle.readFile();
      // A cache hit must not wait for the shared database pool or disk writers.
      if(!this.touching&&(this.touches.get(key)??0)<Date.now()-300_000){
        this.touching=true;this.touches.set(key,Date.now());
        while(this.touches.size>2048)this.touches.delete(this.touches.keys().next().value!);
        void this.pool.query("UPDATE rockdev.national_tile_cache SET last_used_at=clock_timestamp() WHERE cache_key=$1 AND last_used_at<clock_timestamp()-interval '5 minutes'",[key])
          .catch(()=>{this.touches.delete(key);}).finally(()=>{this.touching=false;});
      }
      return data;
    } catch(error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
    finally { await handle?.close(); }
  }
  async put(key:string,data:Buffer):Promise<void> {
    if (!/^[a-f0-9]{64}$/u.test(key) || !data.length || data.length>MAX_BYTES) throw new Error("invalid cache tile");
    if (data.length>this.maximumBytes) return;
    await mkdir(this.root,{recursive:true,mode:0o700});
    const client=await this.pool.connect();
    let temporary:string|undefined;let locked=false;
    try {
      locked=(await client.query<{locked:boolean}>("SELECT pg_try_advisory_lock(hashtextextended('rockdev:national-tile-cache',0)) locked")).rows[0]!.locked;
      // Cache persistence is optional. Another process must not occupy our
      // database pool with connections waiting for its filesystem work.
      if(!locked)return;
      await client.query("BEGIN");
      // All writers and eviction serialize. Readers tolerate eviction as a miss.
      // Remove a prior copy and interrupted stage before reserving replacement
      // bytes. A crash must not leave two files counted as one cache entry.
      await client.query("SELECT cache_key FROM rockdev.national_tile_cache WHERE cache_key=$1 FOR UPDATE",[key]);
      for(const path of [join(this.root,key),join(this.root,`.${key}.partial`)])
        await unlink(path).catch(e=>{if(e.code!=="ENOENT")throw e;});
      await client.query("DELETE FROM rockdev.national_tile_cache WHERE cache_key=$1",[key]);
      const usage=(await client.query<{bytes:string;expired:string}>(`SELECT coalesce(sum(byte_size),0)::text AS bytes,
        coalesce(sum(byte_size) FILTER(WHERE last_used_at<clock_timestamp()-interval '7 days'
          AND (pinned_until IS NULL OR pinned_until<clock_timestamp())),0)::text expired FROM rockdev.national_tile_cache`)).rows[0]!;
      const total=Number(usage.bytes);
      let disk=await statfs(this.root);
      let required=Math.max(Number(usage.expired),total+data.length-this.maximumBytes,Math.ceil(disk.blocks*disk.bsize*this.reserveFraction)-disk.bavail*disk.bsize+data.length);
      if(required>0) {
        const oldest=await client.query<{cache_key:string;byte_size:string}>(`SELECT cache_key,byte_size FROM rockdev.national_tile_cache
          WHERE pinned_until IS NULL OR pinned_until<clock_timestamp() ORDER BY last_used_at LIMIT 1000 FOR UPDATE`);
        const planned:typeof oldest.rows=[];let plannedBytes=0;
        for(const row of oldest.rows){planned.push(row);plannedBytes+=Number(row.byte_size);if(plannedBytes>=required)break;}
        const operationId=randomUUID(),evidence={policy:'TILE_CACHE_SEVEN_DAYS_AND_CAPACITY_V1',files:planned};
        if(planned.length){
          await client.query(`INSERT INTO rockdev.discovery_storage_retention_events(operation_id,action,scope,object_key,evidence,evidence_sha256)
            VALUES($1,'AUTHORIZED','RETIRED_MAP_CACHE',$2,$3,$4)`,[operationId,`national-cache/${operationId}`,evidence,createHash('sha256').update(canonicalJson(evidence)).digest('hex')]);
          // Keep deletion authorization durable even if a filesystem operation
          // or the later accounting acknowledgement is interrupted.
          await client.query('COMMIT');await client.query('BEGIN');
        }
        for(const row of planned) {
          await unlink(join(this.root,row.cache_key)).catch(e=>{if(e.code!=="ENOENT") throw e;});
          await unlink(join(this.root,`.${row.cache_key}.partial`)).catch(e=>{if(e.code!=="ENOENT")throw e;});
          await client.query("DELETE FROM rockdev.national_tile_cache WHERE cache_key=$1",[row.cache_key]);
          required-=Number(row.byte_size); if(required<=0) break;
        }
        if(planned.length)await client.query(`INSERT INTO rockdev.discovery_storage_retention_events(operation_id,action,scope,object_key,evidence,evidence_sha256)
          VALUES($1,'REMOVED','RETIRED_MAP_CACHE',$2,$3,$4)`,[operationId,`national-cache/${operationId}`,evidence,createHash('sha256').update(canonicalJson(evidence)).digest('hex')]);
      }
      disk=await statfs(this.root);
      if(required>0 || disk.bavail*disk.bsize-data.length<disk.blocks*disk.bsize*this.reserveFraction) { await client.query("COMMIT"); return; }
      // Reserve bytes durably before writing. A crash can leave a counted cache
      // miss; it cannot leave uncounted final tiles outside the storage budget.
      await client.query(`INSERT INTO rockdev.national_tile_cache(cache_key,byte_size,pinned_until) VALUES($1,$2,clock_timestamp()+interval '1 minute')
        ON CONFLICT(cache_key) DO UPDATE SET byte_size=excluded.byte_size,last_used_at=clock_timestamp(),pinned_until=excluded.pinned_until`,[key,data.length]);
      await client.query("COMMIT");
      temporary=join(this.root,`.${key}.partial`);
      await unlink(temporary).catch(e=>{if(e.code!=="ENOENT")throw e;});
      const handle=await open(temporary,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
      try {await handle.writeFile(data);await handle.sync();} finally {await handle.close();}
      await rename(temporary,join(this.root,key)); temporary=undefined;
      await client.query("UPDATE rockdev.national_tile_cache SET pinned_until=NULL WHERE cache_key=$1",[key]);
    } catch(error) {await client.query("ROLLBACK").catch(()=>undefined);throw error;}
    finally {if(temporary) await unlink(temporary).catch(()=>undefined);
      if(locked)await client.query("SELECT pg_advisory_unlock(hashtextextended('rockdev:national-tile-cache',0))").catch(()=>undefined);client.release();}
  }
}

function mercatorY(latitude:number):number {return Math.log(Math.tan(Math.PI/4+Math.max(-85.05112878,Math.min(85.05112878,latitude))*Math.PI/360));}
export function wmsRequest(source:NonNullable<RockdevCoverageV4["online"]>,z:number,x:number,y:number):URL {
  const url=new URL(source.baseUrl);
  if(url.protocol!=="https:" || !ALLOWED_HOSTS.has(url.hostname) || url.username || url.password || url.port) throw new NationalTileError("provider_not_approved",503);
  const [w,s,e,n]=tileBounds(z,x,y);
  const bbox=source.spatialReference==="EPSG:3857" ? [w*Math.PI/180*6378137,mercatorY(s)*6378137,e*Math.PI/180*6378137,mercatorY(n)*6378137]
    : source.spatialReference==="EPSG:4326" && source.version==="1.3.0" ? [s,w,n,e] : [w,s,e,n];
  url.search=new URLSearchParams({service:"WMS",request:"GetMap",version:source.version,layers:source.layers,styles:source.styles,
    format:source.format,transparent:"true",width:String(SIZE),height:String(SIZE),
    [source.version==="1.3.0"?"crs":"srs"]:source.spatialReference,bbox:bbox.join(",")}).toString();
  return url;
}
async function boundedImage(response:Response):Promise<Buffer> {
  if(!response.ok){await response.body?.cancel().catch(()=>undefined);throw new NationalTileError(`provider_http_${response.status}`,503);}
  if(!/^image\/(png|jpeg|webp)(;|$)/iu.test(response.headers.get("content-type")??"")) {
    await response.body?.cancel().catch(()=>undefined);
    throw new NationalTileError(/xml/iu.test(response.headers.get("content-type")??"")?"provider_wms_exception":"provider_image_required",503);
  }
  if(Number(response.headers.get("content-length"))>MAX_BYTES || !response.body){
    await response.body?.cancel().catch(()=>undefined);throw new NationalTileError("provider_response_too_large",503);
  }
  const chunks:Uint8Array[]=[]; let size=0; const reader=response.body.getReader();
  try {for(;;) {const item=await reader.read();if(item.done)break;size+=item.value.byteLength;
    if(size>MAX_BYTES) throw new NationalTileError("provider_response_too_large",503);chunks.push(item.value);}}
  catch(error) {await reader.cancel().catch(()=>undefined);throw error;}
  finally {reader.releaseLock();}
  return Buffer.concat(chunks,size);
}
export async function reprojectWms(data:Buffer,crs:string,z:number,x:number,y:number):Promise<Buffer> {
  const decoded=await sharp(data,{limitInputPixels:SIZE*SIZE,failOn:"error"}).ensureAlpha().raw().toBuffer({resolveWithObject:true})
    .catch(()=>{throw new NationalTileError("provider_image_decode_failed",503);});
  if(decoded.info.width!==SIZE || decoded.info.height!==SIZE || decoded.info.channels!==4) throw new NationalTileError("provider_dimensions_invalid",503);
  if(crs==="EPSG:3857") return decoded.data;
  const [,south,,north]=tileBounds(z,x,y), result=Buffer.alloc(SIZE*SIZE*4);
  // WMS geographic rows are linear in latitude; Mercator rows are not. Resample
  // in world coordinates at pixel centers (bilinear), preserving alpha.
  for(let row=0;row<SIZE;row++) {
    const latitude=Math.atan(Math.sinh(Math.PI*(1-2*(y+(row+0.5)/SIZE)/2**z)))*180/Math.PI;
    const sourceRow=Math.max(0,Math.min(SIZE-1,(north-latitude)/(north-south)*SIZE-0.5));
    const lower=Math.floor(sourceRow), upper=Math.min(SIZE-1,lower+1), fraction=sourceRow-lower;
    for(let column=0;column<SIZE*4;column++) result[row*SIZE*4+column]=Math.round(decoded.data[lower*SIZE*4+column]!*(1-fraction)+decoded.data[upper*SIZE*4+column]!*fraction);
  }
  return result;
}
function extentArea(bounds:TileExtent):Extract<RockdevGeoJsonArea,{type:'Polygon'}> {
  const {west,south,east,north}=bounds;
  return {type:'Polygon',coordinates:[[[west,south],[east,south],[east,north],[west,north],[west,south]]]};
}
function extentHasPixelFootprint(bounds:TileExtent,z:number):boolean {
  const scale=2**z*SIZE;
  return Math.max((bounds.east-bounds.west)/360*scale,
    (mercatorY(bounds.north)-mercatorY(bounds.south))/(2*Math.PI)*scale)>=1;
}
function displayPolygons(area:RockdevGeoJsonArea,z:number){
  // Test each island/component, not a rectangle spanning an archipelago.
  return (area.type==='Polygon'?[area.coordinates]:area.coordinates).filter(coordinates=>{
    const [west,south,east,north]=polygonBounds({type:'Polygon',coordinates})[0]!;
    return extentHasPixelFootprint({west,south,east,north},z);
  });
}
async function mask(area:RockdevGeoJsonArea,z:number,x:number,y:number,extent?:TileExtent):Promise<Buffer> {
  // An area smaller than a display pixel has no useful imagery footprint at
  // this scale. Avoid antialiasing noise triggering continent-scale requests.
  if(extent&&!extentHasPixelFootprint(extent,z))return Buffer.alloc(SIZE*SIZE*4);
  const polygons=displayPolygons(area,z);
  if(!polygons.length)return Buffer.alloc(SIZE*SIZE*4);
  const paths=polygons.map(polygon=>polygon.map(ring=>ring.map(([lon,lat],i)=>
    `${i===0?"M":"L"}${(((lon+180)/360*2**z-x)*SIZE).toFixed(3)},${(((1-mercatorY(lat)/Math.PI)/2*2**z-y)*SIZE).toFixed(3)}`).join(" ")+"Z").join(" "));
  const scope=extent?extentArea(extent):undefined;
  const clip=scope?scope.coordinates[0]!.map(([lon,lat],i)=>`${i===0?'M':'L'}${(((lon+180)/360*2**z-x)*SIZE).toFixed(3)},${(((1-mercatorY(lat)/Math.PI)/2*2**z-y)*SIZE).toFixed(3)}`).join(' ')+'Z':undefined;
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256">${extent?`<defs><clipPath id="extent"><path d="${clip}"/></clipPath></defs>`:''}${paths.map(d=>`<path d="${d}" fill="white" fill-rule="evenodd"${extent?' clip-path="url(#extent)"':''}/>`).join("")}</svg>`;
  return sharp(Buffer.from(svg),{limitInputPixels:SIZE*SIZE}).ensureAlpha().raw().toBuffer();
}

// Upgrade unpublished tile staging from earlier workers without changing a
// published pack or retaining pixels outside its declared selected area.
export async function clipTileToExtent(data:Buffer,extent:TileExtent,z:number,x:number,y:number):Promise<Buffer> {
  const pixels=await reprojectWms(data,'EPSG:3857',z,x,y),selected=extentHasPixelFootprint(extent,z)
    ?await mask(extentArea(extent),z,x,y):Buffer.alloc(SIZE*SIZE*4);
  for(let i=3;i<pixels.length;i+=4){
    pixels[i]=Math.round(pixels[i]!*selected[i]!/255);
    if(pixels[i]===0)pixels.fill(0,i-3,i+1);
  }
  return sharp(pixels,{raw:{width:SIZE,height:SIZE,channels:4}}).png().toBuffer();
}

export class NationalTileService {
  private readonly pending=new Map<string,Promise<TileDelivery>>();
  private activeRenders=0;
  private readonly recent=new Map<string,Buffer>();
  private recentBytes=0;
  private readonly writes=new Map<string,Buffer>();
  private writeBytes=0;
  private writing=false;
  private remember(key:string,bytes:Buffer) {
    this.recent.set(key,bytes);this.recentBytes+=bytes.length;
    while(this.recent.size>128||this.recentBytes>16*1024**2){const oldest=this.recent.keys().next().value!;
      this.recentBytes-=this.recent.get(oldest)!.length;this.recent.delete(oldest);}
    if(this.writes.has(key)||this.writes.size>=64||this.writeBytes+bytes.length>8*1024**2)return;
    this.writes.set(key,bytes);this.writeBytes+=bytes.length;
    if(!this.writing)void this.persist();
  }
  private async persist() {
    this.writing=true;
    try {for(const [key,bytes] of this.writes){
      await this.cache.put(key,bytes).catch(()=>undefined);
      this.writes.delete(key);this.writeBytes-=bytes.length;
    }}finally{this.writing=false;}
  }
  private readonly renderQueue:(()=>void)[]=[];
  private readonly archives=new Map<string,PMTiles>();
  private readonly health=new Map<string,{failure:string;retryAt:number}>();
  private readonly tileFailures=new Map<string,{sourceId:string;failure:string;retryAt:number}>();
  private readonly probes=new Map<string,Promise<Buffer>>();
  constructor(readonly catalog:RockdevNationalMapCatalog,private readonly cache:TileCache,
    private readonly options:{fetch?:typeof fetch;archiveRoot?:string;extent?:TileExtent;publishedImagery?:PublishedImageryProvider;recordProvenance?:boolean;offlineOnly?:boolean;
      health?:(source:RockdevCoverageV4,failure:string|null)=>Promise<void>}={}) {}
  providerHealth():Record<string,{failure:string;retryAt:number}> {return Object.fromEntries(this.health);}
  async tile(sourceId:string,revision:string,z:number,x:number,y:number,localPublicationRevision?:string):Promise<Buffer> {
    const delivery=await this.browserTile(sourceId,revision,z,x,y,localPublicationRevision);
    // Offline packs must never retain an outage as permanent missing imagery.
    if(!delivery.complete)throw new NationalTileError("partial_provider_outage",503);
    return delivery.bytes;
  }
  async browserTile(sourceId:string,revision:string,z:number,x:number,y:number,localPublicationRevision?:string):Promise<TileDelivery> {
    tileBounds(z,x,y);
    if(localPublicationRevision!==undefined&&(!/^[0-9]{1,18}$/u.test(localPublicationRevision)||sourceId!=='ortofotos'))
      throw new NationalTileError('invalid_local_publication_revision',400);
    if(localPublicationRevision!==undefined&&!this.options.publishedImagery)throw new NationalTileError('local_imagery_unavailable',503);
    const source=sourceId==="ortofotos"?undefined:this.catalog.coverage.find(s=>s.sourceId===sourceId);
    // Tile URLs and frozen pack files bind the imagery source, whose revision
    // can remain stable when unrelated layers change the overall catalog.
    const sourceVersion=sourceId==="ortofotos"
      ?this.catalog.sources.find(s=>s.sourceId===sourceId&&s.kind==="XYZ_RASTER"&&"mosaic" in s&&s.mosaic)?.sourceVersion
      :source?.sourceVersion;
    if(!sourceVersion) throw new NationalTileError("source_not_found",404);
    if(revision!==sourceVersion) throw new NationalTileError("source_revision_unavailable",409);
    const extent=this.options.extent;
    const candidates=coverageAtTile(source?[source]:this.catalog.coverage,z,x,y).filter(s=>(!this.options.offlineOnly||
      s.rights.offlineAllowed&&s.rights.redistributionAllowed)&&(!extent||
      polygonBounds(s.coverage).some(b=>boundsIntersect(b,[extent.west,extent.south,extent.east,extent.north]))));
    const key=createHash("sha256").update(canonicalJson({deliveryVersion:5,policy:ORTHOPHOTO_SELECTION_POLICY,localPublicationRevision:localPublicationRevision??null,revision,sourceId,z,x,y,sources:candidates,
      ...(extent?{extent}:{} )})).digest("hex");
    const recent=this.options.recordProvenance?undefined:this.recent.get(key);if(recent)return {bytes:recent,complete:true};
    const pending=this.pending.get(key);if(pending)return pending;
    // A viewport routinely requests dozens of tiles. Bound waiting work while
    // keeping only four decoded images/provider requests active at a time.
    if(this.pending.size>=128) throw new NationalTileError("tile_capacity_busy",429);
    const work=(async()=>{
      const hit=this.options.recordProvenance?undefined:await this.cache.get(key).catch(()=>undefined);if(hit)return {bytes:hit,complete:true};
      const result=await this.queuedRender(candidates,z,x,y,localPublicationRevision,{sourceId,sourceVersion});
      if(result.complete)this.remember(key,result.bytes);
      return result;
    })().finally(()=>this.pending.delete(key));
    this.pending.set(key,work);return work;
  }
  private async queuedRender(sources:RockdevCoverageV4[],z:number,x:number,y:number,localPublicationRevision:string|undefined,identity:{sourceId:string;sourceVersion:string}):Promise<TileDelivery> {
    if(this.activeRenders>=4)await new Promise<void>((resolve,reject)=>{
      const ready=()=>{clearTimeout(timer);resolve();};
      const timer=setTimeout(()=>{const index=this.renderQueue.indexOf(ready);if(index>=0)this.renderQueue.splice(index,1);
        reject(new NationalTileError('tile_capacity_busy',429));},10000);
      this.renderQueue.push(ready);
    });
    else this.activeRenders++;
    try {
      const local=localPublicationRevision===undefined?[]:await this.options.publishedImagery!.candidates(localPublicationRevision,z,x,y);
      if(local.length>128)throw new NationalTileError('local_imagery_capacity',503);
      const candidates:ImageryCandidate[]=[...sources.map(source=>{
        const online=source.online&&z>=(source.online.minimumZoom??0)&&z<=(source.online.maximumZoom??24);
        const maxHostedZoom=Math.max(-1,...source.hosted.map(archive=>archive.maximumZoom));
        const latitude=tileBounds(z,x,y)[1],sampling=!online&&maxHostedZoom>=0&&z>maxHostedZoom?
          40075016.68557849*Math.cos(latitude*Math.PI/180)/(256*2**maxHostedZoom):0;
        return {...source,resolutionMetres:source.resolutionMetres===null?null:Math.max(source.resolutionMetres,sampling),local:!online,origin:'CATALOG' as const,
          unsupportedScale:!online&&!source.hosted.some(archive=>z>=archive.minimumZoom),
          pixels:async()=>undefined,delivery:()=>this.sourcePixels(source,z,x,y)};
      }),...local.map(source=>({...source,local:true,origin:'PUBLISHED_LOCAL' as const,delivery:async()=>{const bytes=await source.pixels();return bytes?{bytes,complete:true}:undefined;}}))];
      candidates.sort(compareOrthophotoQuality);
      return await this.render(candidates,z,x,y,localPublicationRevision,candidates.length?[]:[{...identity,reason:'outside_reviewed_coverage'}]);
    }
    finally {
      const next=this.renderQueue.shift();
      if(next)next();else this.activeRenders--;
    }
  }
  private async render(sources:ImageryCandidate[],z:number,x:number,y:number,localPublicationRevision:string|undefined,notices:ImageryNoDataNotice[]):Promise<TileDelivery> {
    const result=Buffer.alloc(SIZE*SIZE*4),resolvedSources:ResolvedImagerySource[]=[];let failed=false,contributed=false,emptyOnly=true;
    const diagnostics:ImageryTileDiagnostics={policy:ORTHOPHOTO_SELECTION_POLICY,tile:[z,x,y],localPublicationRevision:localPublicationRevision??null,
      failures:[],contributions:[],retryAfterSeconds:null,notices};
    // Native resolution, then acquisition date; local wins equivalent quality.
    for(const source of sources) {
      const coverageMask=await mask(source.coverage,z,x,y,this.options.extent);
      const notice=(reason:ImageryNoDataReason)=>notices.push({sourceId:source.sourceId,sourceVersion:source.sourceVersion,reason});
      if(!coverageMask.some((n,i)=>i%4===3&&n>0)){
        notice(!displayPolygons(source.coverage,z).length||this.options.extent&&!extentHasPixelFootprint(this.options.extent,z)
          ?'subpixel_coverage':'outside_reviewed_coverage');continue;
      }
      if(source.unsupportedScale){notice('unsupported_scale');continue;}
      if(!coverageMask.some((n,i)=>i%4===3&&n>0&&result[i]===0))continue;
      try {
        const delivery=await source.delivery();
        if(!delivery)continue;
        const pixels=delivery.bytes;if(pixels.length!==SIZE*SIZE*4)throw new NationalTileError('local_imagery_dimensions',503);
        failed ||= !delivery.complete;let ownsPixel=false;
        if(!delivery.complete)diagnostics.failures.push({sourceId:source.sourceId,sourceVersion:source.sourceVersion,reason:'partial_source_outage'});
        if(!delivery.complete)emptyOnly=false;
        for(let i=0;i<result.length;i+=4) if(result[i+3]===0 && coverageMask[i+3]!>0 && pixels[i+3]!>0) {
          pixels.copy(result,i,i,i+4);result[i+3]=Math.round(pixels[i+3]!*coverageMask[i+3]!/255);contributed=true;ownsPixel=true;
        }
        if(ownsPixel){diagnostics.contributions.push(source.sourceId);resolvedSources.push({sourceId:source.sourceId,sourceVersion:source.sourceVersion,origin:source.origin});}
      } catch(error) {
        failed=true;
        diagnostics.failures.push({sourceId:source.sourceId,sourceVersion:source.sourceVersion,reason:error instanceof NationalTileError?error.code:'local_imagery_unavailable'});
        if(!(error instanceof NationalTileError&&error.code==='provider_empty_image')){
          emptyOnly=false;if(sources.length===1){diagnostics.retryAfterSeconds=60;
            throw new NationalTileError(error instanceof NationalTileError?error.code:'local_imagery_unavailable',503,diagnostics);}
        }
      }
    }
    // A transparent WMS response can be an ocean or source-boundary gap. Show
    // transparency in the browser without caching it as durable missing data.
    // Transport, decode and HTTP failures still surface as 503.
    diagnostics.retryAfterSeconds=failed?60:null;
    if(failed&&!contributed&&!emptyOnly) throw new NationalTileError("provider_unavailable",503,diagnostics);
    return {bytes:await sharp(result,{raw:{width:SIZE,height:SIZE,channels:4}}).png().toBuffer(),complete:!failed,diagnostics,
      resolvedSources:[...new Map(resolvedSources.map(source=>[JSON.stringify(source),source])).values()]};
  }
  private async sourcePixels(source:RockdevCoverageV4,z:number,x:number,y:number):Promise<TileDelivery|undefined> {
    const bounds=tileBounds(z,x,y);
    const local=Buffer.alloc(SIZE*SIZE*4);let hostedUnavailable=false;
    const coverageMask=await mask(source.coverage,z,x,y,this.options.extent);
    for(const hosted of source.hosted) {
      if(z<hosted.minimumZoom ||
        !polygonBounds(hosted.coverage).some(b=>boundsIntersect(b,bounds)))continue;
      if(!this.options.archiveRoot){hostedUnavailable=true;continue;}
      const file=basename(new URL(hosted.archiveUrl).pathname);
      if(!/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.pmtiles$/u.test(file)) throw new Error("invalid hosted archive name");
      let archive=this.archives.get(hosted.archiveSha256);
      if(!archive) {
        const path=join(this.options.archiveRoot,file);
        archive=new PMTiles({getKey:()=>hosted.archiveSha256,getBytes:async(offset,length)=>{
          if(!Number.isSafeInteger(offset)||!Number.isSafeInteger(length)||length<1||length>MAX_BYTES||offset<0||offset+length>hosted.archiveByteSize)throw new Error("invalid archive range");
          const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
          try {const stat=await handle.stat();if(!stat.isFile()||stat.size!==hosted.archiveByteSize)throw new Error("archive size mismatch");
            const data=Buffer.alloc(length);const read=await handle.read(data,0,length,offset);if(read.bytesRead!==length)throw new Error("short archive read");
            return {data:data.buffer as ArrayBuffer};}finally{await handle.close();}
        }});this.archives.set(hosted.archiveSha256,archive);
      }
      let pixels:Buffer|undefined;
      try {
        const nativeZoom=Math.min(z,hosted.maximumZoom),factor=2**(z-nativeZoom);
        const tile=await archive.getZxy(nativeZoom,Math.floor(x/factor),Math.floor(y/factor));
        if(tile){
          const parent=await reprojectWms(Buffer.from(tile.data),"EPSG:3857",nativeZoom,Math.floor(x/factor),Math.floor(y/factor));
          pixels=parent;
          if(factor>1){
            pixels=Buffer.alloc(SIZE*SIZE*4);
            // A hosted overview remains visible while finer imagery recovers.
            // Sampling uses the child's exact position inside its parent tile.
            for(let row=0;row<SIZE;row++)for(let column=0;column<SIZE;column++){
              const px=Math.min(SIZE-1,Math.floor(((x%factor)*SIZE+column+.5)/factor));
              const py=Math.min(SIZE-1,Math.floor(((y%factor)*SIZE+row+.5)/factor));
              parent.copy(pixels,(row*SIZE+column)*4,(py*SIZE+px)*4,(py*SIZE+px)*4+4);
            }
          }
        }else hostedUnavailable=true;
      } catch {
        // An unavailable retained archive must not prevent official delivery.
        this.archives.delete(hosted.archiveSha256);
        hostedUnavailable=true;
        continue;
      }
      if(pixels) {
        const hostedMask=await mask(hosted.coverage,z,x,y);
        for(let i=0;i<pixels.length;i+=4) if(local[i+3]===0&&hostedMask[i+3]!>0&&pixels[i+3]!>0) {
          pixels.copy(local,i,i,i+4);local[i+3]=Math.round(pixels[i+3]!*hostedMask[i+3]!/255);
        }
        if(z<=hosted.maximumZoom&&coverageMask.every((n,i)=>i%4!==3||n===0||local[i]!>=n))return {bytes:local,complete:true};
      }
    }
    const minimum=source.online?.minimumZoom??0,maximum=source.online?.maximumZoom??24;
    if(!source.online||z<minimum||z>maximum){
      if(hostedUnavailable&&!local.some((n,i)=>i%4===3&&n>0))throw new NationalTileError('hosted_imagery_unavailable',503);
      return {bytes:local,complete:!hostedUnavailable};
    }
    try {
      const fallback=await this.onlinePixels(source,z,x,y);
      // Coarse hosted overviews fill online nodata, never mask finer pixels.
      for(let i=0;i<local.length;i+=4)if(local[i+3]!>0&&fallback[i+3]===0)local.copy(fallback,i,i,i+4);
      return {bytes:fallback,complete:true};
    }catch(error) {
      if(!local.some((n,i)=>i%4===3&&n>0))throw error;
      return {bytes:local,complete:false};
    }
  }
  private async onlinePixels(source:RockdevCoverageV4,z:number,x:number,y:number):Promise<Buffer> {
    const key=JSON.stringify([source.sourceId,source.sourceVersion,z,x,y]),state=this.tileFailures.get(key);
    if(state&&state.retryAt>Date.now())throw new NationalTileError(state.failure,503);
    const probe=this.probes.get(key);if(probe)return probe;
    const work=this.requestOnline(source,z,x,y);
    this.probes.set(key,work);
    try{return await work;}finally{this.probes.delete(key);}
  }
  private async requestOnline(source:RockdevCoverageV4,z:number,x:number,y:number):Promise<Buffer> {
    try {
      const response=await (this.options.fetch??fetch)(wmsRequest(source.online!,z,x,y),{redirect:"error",signal:AbortSignal.timeout(15000)});
      const result=await reprojectWms(await boundedImage(response),source.online!.spatialReference,z,x,y);
      // A fully transparent provider response inside declared coverage is not
      // durable evidence that no photography exists at this location.
      if(!result.some((value,index)=>index%4===3&&value>0))throw new NationalTileError('provider_empty_image',503);
      this.tileFailures.delete(JSON.stringify([source.sourceId,source.sourceVersion,z,x,y]));
      // A healthy neighbor is not evidence that the failed coordinate recovered.
      if(this.health.has(source.sourceId)&&![...this.tileFailures.values()].some(f=>f.sourceId===source.sourceId)){
        this.health.delete(source.sourceId);await this.options.health?.(source,null).catch(()=>undefined);
      }
      return result;
    }catch(error) {
      // Empty pixels can be a local coastal/nodata gap. Do not trip the whole
      // provider circuit or advertise an outage for otherwise healthy tiles.
      const cause=(error as {cause?:{code?:string}}).cause?.code??"";
      const failure=error instanceof NationalTileError?error.code
        : /TLS|CERT|SSL/u.test(cause)?"provider_tls_failed"
        : /ENOTFOUND|EAI_AGAIN/u.test(cause)?"provider_dns_failed"
        : /CONNECT_TIMEOUT|ETIMEDOUT/u.test(cause)?"provider_connect_timeout"
        : error instanceof Error&&error.name==="TimeoutError"?"provider_request_timeout":"provider_transport_failed";
      const key=JSON.stringify([source.sourceId,source.sourceVersion,z,x,y]),retryAt=Date.now()+60000;
      if(this.tileFailures.size>=1024&&!this.tileFailures.has(key))this.tileFailures.delete(this.tileFailures.keys().next().value!);
      this.tileFailures.set(key,{sourceId:source.sourceId,failure,retryAt});
      if(failure==='provider_empty_image')throw new NationalTileError(failure,503);
      const changed=this.health.get(source.sourceId)?.failure!==failure;this.health.set(source.sourceId,{failure,retryAt});
      if(changed)await this.options.health?.(source,failure).catch(()=>undefined);
      throw new NationalTileError(failure,503);
    }
  }
}

export * from "./pack-plan.js";
export * from "./geographic-search.js";

export * from "./published.js";
export * from './approach-network-artifacts.js';
