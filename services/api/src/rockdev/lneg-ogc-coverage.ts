import {z} from 'zod';
import {geologyContains,LnegBoundsSchema,LnegUnitSchema,RockdevGeoJsonAreaSchema,
  type LnegUnit} from '@topomare/rockdev-contracts';
import {MemoryBoundedCache} from './memory-bounded-cache.js';

const COLLECTIONS=[
  {scale:50000,collectionId:'cgp50k-prt-lneg-en-50k-lithology'},
  {scale:200000,collectionId:'cgp200k-prt-lneg-en-200k-lithology'},
  {scale:1000000,collectionId:'cgp1m-prt-lneg-en-1m-lithology'},
] as const;
export type LnegScale=typeof COLLECTIONS[number]['scale'];
export function lnegCollectionId(scale:LnegScale){
  const collection=COLLECTIONS.find(item=>item.scale===scale);
  if(!collection)throw Error('Unsupported LNEG scale');
  return collection.collectionId;
}
export interface CoverageFeature {unit:LnegUnit;geometry:z.infer<typeof RockdevGeoJsonAreaSchema>;bounds:[number,number,number,number]}
export interface Coverage {observedAt:string;features:CoverageFeature[]}
/** Conservative JS heap estimate, including coordinate arrays, not just JSON bytes. */
export function coverageBytes(coverage:Coverage):number {
  let bytes=256;
  for(const feature of coverage.features){
    bytes+=2048+2*(feature.unit.name.length+(feature.unit.lithology?.length??0)+(feature.unit.age?.length??0));
    const polygons=feature.geometry.type==='Polygon'?[feature.geometry.coordinates]:feature.geometry.coordinates;
    for(const polygon of polygons){bytes+=128;for(const ring of polygon)bytes+=128+ring.length*128;}
  }
  return bytes;
}
export class LnegOgcUnavailableError extends Error {
  readonly code='lneg_ogc_unavailable';
}
const Feature=z.object({type:z.literal('Feature'),id:z.union([z.string(),z.number()]),
  geometry:RockdevGeoJsonAreaSchema,properties:z.record(z.unknown())}).passthrough();
const FeaturePage=z.object({type:z.literal('FeatureCollection'),features:z.array(Feature).max(1001),
  numberReturned:z.number().int().nonnegative().optional(),timeStamp:z.string().datetime({offset:true}).optional(),
  links:z.array(z.object({rel:z.string(),href:z.string().url()}).passthrough()).max(100).optional()}).passthrough();

function geometryBounds(geometry:CoverageFeature['geometry']):CoverageFeature['bounds']{
  let west=Infinity,south=Infinity,east=-Infinity,north=-Infinity;
  const polygons=geometry.type==='Polygon'?[geometry.coordinates]:geometry.coordinates;
  for(const polygon of polygons)for(const ring of polygon)for(const [lon,lat] of ring){
    west=Math.min(west,lon);south=Math.min(south,lat);east=Math.max(east,lon);north=Math.max(north,lat);
  }
  return [west,south,east,north];
}
function property(properties:Record<string,unknown>,...names:string[]):string|null{
  for(const suffix of names){const value=Object.entries(properties).find(([name])=>name===suffix||name.endsWith(`_${suffix}`))?.[1];
    if(typeof value==='string'&&value.trim())return value.trim().slice(0,4000);
  }return null;
}
function asFeature(raw:z.infer<typeof Feature>,scale:LnegScale,collectionId:string):CoverageFeature{
  const name=property(raw.properties,'featurename','featureName','unitName')??String(raw.id);
  const lithology=property(raw.properties,'representativelithology_label','representativelit_2','representativelit',
    'representativeLithology_label');
  const age=property(raw.properties,'age','stage','series','system','representativeAge_label');
  const unit=LnegUnitSchema.parse({collectionId,featureId:String(raw.id),scale,name,lithology,age});
  return {unit,geometry:raw.geometry,bounds:geometryBounds(raw.geometry)};
}
function allowed(url:URL,collectionId:string){
  return url.protocol==='https:'&&url.hostname==='ogcapi.lneg.pt'&&!url.username&&!url.password&&
    url.pathname===`/collections/${collectionId}/items`;
}
async function boundedJson(response:Response){
  if(!response.ok)throw Error(`LNEG OGC API returned ${response.status}`);
  if(Number(response.headers.get('content-length')??0)>8*1024**2)throw Error('LNEG OGC page exceeds 8 MiB');
  const reader=response.body?.getReader();if(!reader)throw Error('LNEG OGC response has no body');
  let length=0;const chunks:Uint8Array[]=[];
  try{while(true){const {done,value}=await reader.read();if(done)break;length+=value.byteLength;
    if(length>8*1024**2)throw Error('LNEG OGC page exceeds 8 MiB');chunks.push(value);}}
  finally{await reader.cancel().catch(()=>undefined);}
  return FeaturePage.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
}
async function boundedBytes(response:Response,maximum:number){
  if(!response.ok)throw Error(`LNEG OGC API returned ${response.status}`);
  if(Number(response.headers.get('content-length')??0)>maximum)throw Error('LNEG OGC response exceeds its byte bound');
  const reader=response.body?.getReader();if(!reader)throw Error('LNEG OGC response has no body');
  let length=0;const chunks:Uint8Array[]=[];
  try{while(true){const {done,value}=await reader.read();if(done)break;length+=value.byteLength;
    if(length>maximum)throw Error('LNEG OGC response exceeds its byte bound');chunks.push(value);}}
  finally{await reader.cancel().catch(()=>undefined);}
  return Buffer.concat(chunks);
}
type Fetch=typeof fetch;
export class LnegOgcCoverage {
  private readonly cache=new MemoryBoundedCache<Coverage>(16*1024**2,32);
  private readonly pending=new Map<string,Promise<Coverage>>();
  private unavailableUntil=0;
  private activeCoverageRequests=0;
  private readonly waitingCoverageRequests:Array<()=>void>=[];
  constructor(private readonly request:Fetch=fetch){}
  async forBounds(raw:unknown,scale:LnegScale):Promise<Coverage>{
    const bounds=LnegBoundsSchema.parse(raw),collection=COLLECTIONS.find(c=>c.scale===scale);
    if(!collection)throw Error('Unsupported LNEG scale');
    const key=`${scale}:${bounds.west},${bounds.south},${bounds.east},${bounds.north}`;
    const cached=this.cache.get(key);if(cached)return cached;
    const prior=this.pending.get(key);if(prior)return prior;
    if(this.pending.size>=128)throw new LnegOgcUnavailableError('LNEG OGC coverage request capacity reached');
    const value=this.load(bounds,collection.collectionId,scale).then(coverage=>{
      this.cache.set(key,coverage,coverageBytes(coverage));return coverage;
    });
    this.pending.set(key,value);
    try{return await value;}finally{this.pending.delete(key);}
  }
  async forPoint(coordinate:[number,number]){
    const [lon,lat]=coordinate,delta=0.00001;
    const bounds={west:lon-delta,south:lat-delta,east:lon+delta,north:lat+delta};
    let observedAt=new Date().toISOString();
    for(const collection of COLLECTIONS){
      const coverage=await this.forBounds(bounds,collection.scale);
      observedAt=coverage.observedAt;
      const hits=coverage.features.filter(f=>geologyContains(coordinate,f.geometry));
      if(hits.length)return {observedAt:coverage.observedAt,scale:collection.scale,
        features:hits.sort((a,b)=>a.unit.featureId.localeCompare(b.unit.featureId)).slice(0,8)};
    }
    return {observedAt,scale:null,features:[]};
  }
  async outline(collectionId:string,featureId:string){
    const collection=COLLECTIONS.find(item=>item.collectionId===collectionId);
    if(!collection||!featureId||featureId.length>200)throw Error('Unknown LNEG collection or feature');
    const url=new URL(`https://ogcapi.lneg.pt/collections/${collection.collectionId}/items/${encodeURIComponent(featureId)}`);
    url.searchParams.set('f','json');
    const response=await this.request(url,{redirect:'error',headers:{accept:'application/geo+json, application/json'},
      signal:AbortSignal.timeout(12000)});
    const item=Feature.parse(JSON.parse((await boundedBytes(response,4*1024**2)).toString('utf8')));
    if(String(item.id)!==featureId)throw Error('LNEG OGC outline identity changed');
    return {geometry:item.geometry,name:property(item.properties,'featurename','featureName','unitName')??featureId};
  }
  private async load(bounds:z.infer<typeof LnegBoundsSchema>,collectionId:string,scale:LnegScale):Promise<Coverage>{
    const windows=[];
    for(let south=bounds.south;south<bounds.north;south+=2)
      for(let west=bounds.west;west<bounds.east;west+=2)
        windows.push({west,south,east:Math.min(west+2,bounds.east),north:Math.min(south+2,bounds.north)});
    if(windows.length>64)throw Error('LNEG OGC request exceeds its coverage window budget');
    const unique=new Map<string,CoverageFeature>();let observedAt='';
    const budget={requests:0};
    for(const window of windows){
      const page=await this.loadWindowAdaptive(window,collectionId,scale,budget,0);observedAt=page.observedAt;
      for(const feature of page.features)unique.set(feature.unit.featureId,feature);
      if(unique.size>16000)throw Error('LNEG OGC feature budget exceeded');
    }
    return {observedAt,features:[...unique.values()]};
  }
  private async loadWindowAdaptive(bounds:z.infer<typeof LnegBoundsSchema>,collectionId:string,scale:LnegScale,
    budget:{requests:number},depth:number):Promise<Coverage>{
    if(++budget.requests>128)throw Error('LNEG OGC coverage subdivision budget exceeded');
    try{return await this.loadWindow(bounds,collectionId,scale);}
    catch(error){
      if(!(error instanceof Error)||!/(?:page exceeds 8 MiB|pagination exceeded 16 pages|feature budget exceeded)/u.test(error.message)||
        depth>=7||Math.max(bounds.east-bounds.west,bounds.north-bounds.south)<0.05)throw error;
      const splitLongitude=bounds.east-bounds.west>=bounds.north-bounds.south;
      const middle=splitLongitude?(bounds.west+bounds.east)/2:(bounds.south+bounds.north)/2;
      const halves=splitLongitude?
        [{...bounds,east:middle},{...bounds,west:middle}]:
        [{...bounds,north:middle},{...bounds,south:middle}];
      const first=await this.loadWindowAdaptive(halves[0]!,collectionId,scale,budget,depth+1);
      const second=await this.loadWindowAdaptive(halves[1]!,collectionId,scale,budget,depth+1);
      return {observedAt:second.observedAt,features:[...first.features,...second.features]};
    }
  }
  private async loadWindow(bounds:z.infer<typeof LnegBoundsSchema>,collectionId:string,scale:LnegScale):Promise<Coverage>{
    let url=new URL(`https://ogcapi.lneg.pt/collections/${collectionId}/items`);
    url.search=new URLSearchParams({f:'json',bbox:[bounds.west,bounds.south,bounds.east,bounds.north].join(','),limit:'250'}).toString();
    const seen=new Set<string>(),features:CoverageFeature[]=[];let observedAt='';
    for(let pageNumber=0;pageNumber<16;pageNumber++){
      if(!allowed(url,collectionId)||seen.has(url.href))throw Error('LNEG OGC pagination left its allowlist');
      seen.add(url.href);
      const page=await this.coveragePage(url);observedAt=page.timeStamp??new Date().toISOString();
      for(const raw of page.features)features.push(asFeature(raw,scale,collectionId));
      if(features.length>16000)throw Error('LNEG OGC feature budget exceeded');
      const next=page.links?.find(link=>link.rel==='next');
      if(!next)return {observedAt,features};
      url=new URL(next.href,url);
    }
    throw Error('LNEG OGC pagination exceeded 16 pages');
  }
  private async coveragePage(url:URL){
    if(Date.now()<this.unavailableUntil)
      throw new LnegOgcUnavailableError('LNEG OGC API is temporarily unavailable');
    // Browser pan and zoom can open dozens of distinct tile requests. Keep a
    // failing upstream from multiplying 12-second requests across the host.
    if(this.activeCoverageRequests>=12){
      if(this.waitingCoverageRequests.length>=256)
        throw new LnegOgcUnavailableError('LNEG OGC API coverage request capacity reached');
      await new Promise<void>(resolve=>this.waitingCoverageRequests.push(resolve));
      if(Date.now()<this.unavailableUntil)
        throw new LnegOgcUnavailableError('LNEG OGC API is temporarily unavailable');
    }
    this.activeCoverageRequests++;
    try{
      const response=await this.request(url,{redirect:'error',headers:{accept:'application/geo+json, application/json'},
        signal:AbortSignal.timeout(12000)});
      if(response.status===429||response.status>=500){
        await response.body?.cancel().catch(()=>undefined);
        this.unavailableUntil=Date.now()+60000;
        while(this.waitingCoverageRequests.length)this.waitingCoverageRequests.shift()?.();
        throw new LnegOgcUnavailableError(`LNEG OGC API returned ${response.status}`);
      }
      return await boundedJson(response);
    }catch(error){
      if(error instanceof LnegOgcUnavailableError)throw error;
      if(error instanceof Error&&(error.name==='TimeoutError'||error.name==='TypeError')){
        this.unavailableUntil=Date.now()+60000;
        while(this.waitingCoverageRequests.length)this.waitingCoverageRequests.shift()?.();
        throw new LnegOgcUnavailableError(`LNEG OGC API ${error.name==='TimeoutError'?'timed out':'could not be reached'}`);
      }
      throw error;
    }finally{this.activeCoverageRequests--;this.waitingCoverageRequests.shift()?.();}
  }
}
/** Tiles, context and viewport legends share one five-minute coverage cache. */
export const lnegCoverage=new LnegOgcCoverage();
