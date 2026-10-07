import {createHash} from 'node:crypto';
import {lookup} from 'node:dns/promises';
import {request as httpsRequest} from 'node:https';
import {isIPv4} from 'node:net';
import {z} from 'zod';
import {ScanningSourceRefreshCompleteRequestSchema,type ScanningSourcePackage} from '@topomare/rockdev-contracts';
import {discoveryDigest} from './discovery-support.js';

type Feature=z.infer<typeof ScanningSourceRefreshCompleteRequestSchema>['features'][number];
type Adapter=ScanningSourcePackage['adapter'];
export type SourceDocument={value:unknown;sha256:string;byteSize:number};
export type SourceRead=(url:URL,signal:AbortSignal)=>Promise<SourceDocument>;
type Configuration={url:string;idProperty?:string|undefined;nameProperty?:string|undefined};
type Context={config:Configuration;read:(url:URL)=>Promise<unknown>};
type Loader=(context:Context)=>Promise<Feature[]>;

const configuration=z.object({url:z.string().url().max(4000),idProperty:z.string().min(1).max(200).optional(),
  nameProperty:z.string().min(1).max(200).optional()}).strict();
const collection=z.object({type:z.literal('FeatureCollection'),features:z.array(z.object({type:z.literal('Feature'),
  id:z.union([z.string(),z.number().int().safe()]).optional(),geometry:z.unknown(),properties:z.record(z.unknown()).nullable()})),
  numberMatched:z.number().int().nonnegative().optional(),numberReturned:z.number().int().nonnegative().optional(),
  exceededTransferLimit:z.boolean().optional(),links:z.array(z.object({rel:z.string(),href:z.string()})).optional()});

export function publicSourceUrl(value:string|URL){
  const url=new URL(value);
  if(url.protocol!=='https:'||url.username||url.password||url.hash||url.port&&url.port!=='443')
    throw Error('Source URLs must use credential-free HTTPS on port 443.');
  return url;
}
export function publicIpv4(address:string){
  if(!isIPv4(address))return false;
  const [a=0,b=0,c=0]=address.split('.').map(Number);
  // IANA special-purpose space, multicast and future-use space. Conservatively
  // exclude the entire protocol-assignment /24, including its anycast entries.
  return a>0&&a<224&&a!==10&&a!==127&&!(a===169&&b===254)&&!(a===172&&b>=16&&b<=31)
    &&!(a===192&&(b===168||b===0&&(c===0||c===2)||b===88&&c===99))
    &&!(a===100&&b>=64&&b<=127)&&!(a===198&&(b===18||b===19||b===51&&c===100))
    &&!(a===203&&b===0&&c===113);
}

async function abortable<T>(work:Promise<T>,signal:AbortSignal):Promise<T>{
  signal.throwIfAborted();
  return new Promise<T>((resolve,reject)=>{
    const aborted=()=>reject(signal.reason);signal.addEventListener('abort',aborted,{once:true});
    work.then(resolve,reject).finally(()=>signal.removeEventListener('abort',aborted));
  });
}

/** Resolve and pin a public address for each request. Redirects are rejected;
 * pagination is validated independently and may not change the origin. */
export const readPublicSource:SourceRead=async(value,signal)=>{
  signal=AbortSignal.any([signal,AbortSignal.timeout(30_000)]);
  const url=publicSourceUrl(value),addresses=await abortable(lookup(url.hostname,{family:4,all:true}),signal);
  if(!addresses.length||addresses.some(item=>!publicIpv4(item.address)))throw Error('Source host must resolve only to public addresses.');
  const address=addresses[0]!.address;
  return new Promise((resolve,reject)=>{
    const request=httpsRequest(url,{signal,family:4,
      lookup:(_hostname,_options,callback)=>callback(null,address,4),
      headers:{accept:'application/geo+json, application/json','accept-encoding':'identity','user-agent':'Rockdev-scanning-sources/1'}},response=>{
      if(response.statusCode!==200){response.resume();reject(Error(`Source returned HTTP ${response.statusCode??0}.`));return;}
      if(response.headers['content-encoding']&&response.headers['content-encoding']!=='identity'){
        response.destroy();reject(Error('Source returned unsupported content encoding.'));return;
      }
      const chunks:Buffer[]=[];let length=0;const hash=createHash('sha256');
      response.on('data',(chunk:Buffer)=>{
        length+=chunk.length;if(length>32*1024**2){response.destroy(Error('Source page exceeds 32 MiB.'));return;}
        hash.update(chunk);chunks.push(chunk);
      });
      response.on('error',reject);
      response.on('end',()=>{try{resolve({value:JSON.parse(Buffer.concat(chunks).toString('utf8')),sha256:hash.digest('hex'),byteSize:length});}
        catch{reject(Error('Source page is not valid JSON.'));}});
    });
    request.on('error',reject);request.setTimeout(30_000,()=>request.destroy(Error('Source request timed out.')));request.end();
  });
};

function features(raw:unknown,config:Configuration){
  const page=collection.parse(raw);
  const normalized=page.features.map(feature=>{
    const properties=feature.properties??{},id=config.idProperty?properties[config.idProperty]:feature.id??properties.id;
    if(typeof id!=='string'&&!(typeof id==='number'&&Number.isSafeInteger(id)))throw Error('Every source feature needs a stable identifier. Configure its ID field.');
    const name=config.nameProperty?properties[config.nameProperty]:properties.name??properties.nome??id;
    if(typeof name!=='string'&&typeof name!=='number')throw Error('The configured name field must contain text.');
    return {id:String(id),name:String(name),properties,geometry:feature.geometry} as Feature;
  });
  return {page,normalized};
}
const geojson:Loader=async({config,read})=>{
  const {page,normalized}=features(await read(publicSourceUrl(config.url)),config);
  if(page.exceededTransferLimit||page.links?.some(link=>link.rel==='next')||page.numberMatched!==undefined&&page.numberMatched!==normalized.length
    ||page.numberReturned!==undefined&&page.numberReturned!==normalized.length)
    throw Error('This source is paginated; use a paginated service adapter.');
  return normalized;
};
const ogc:Loader=async({config,read})=>{
  const origin=publicSourceUrl(config.url).origin,seen=new Set<string>(),all:Feature[]=[];
  let next:URL|undefined=publicSourceUrl(config.url),expected:number|undefined;
  while(next){
    if(next.origin!==origin||seen.has(next.href))throw Error('Source pagination changed origin or repeated a page.');
    seen.add(next.href);const {page,normalized}=features(await read(next),config);
    if(page.exceededTransferLimit)throw Error('Source page reports an incomplete transfer.');
    if(page.numberMatched!==undefined){
      if(expected!==undefined&&expected!==page.numberMatched)throw Error('The source inventory changed during refresh.');
      expected=page.numberMatched;
    }
    if(page.numberReturned!==undefined&&page.numberReturned!==normalized.length)throw Error('The source page is incomplete.');
    for(const feature of normalized)all.push(feature);
    const links=page.links?.filter(link=>link.rel==='next')??[];
    if(links.length>1)throw Error('Source returned ambiguous pagination.');
    next=links[0]?publicSourceUrl(new URL(links[0].href,next)):undefined;
  }
  if(expected!==undefined&&expected!==all.length)throw Error('The source inventory is incomplete.');
  return all;
};
const arcgis:Loader=async({config,read})=>{
  // Freeze the full ID inventory, then require every requested ID exactly once.
  // https://developers.arcgis.com/rest/services-reference/enterprise/query-feature-service-layer/
  const endpoint=publicSourceUrl(config.url);endpoint.pathname=endpoint.pathname.replace(/\/$/u,'')+'/query';
  const countUrl=new URL(endpoint);countUrl.search=new URLSearchParams({where:'1=1',returnCountOnly:'true',f:'json'}).toString();
  const count=z.object({count:z.number().int().nonnegative()}).parse(await read(countUrl)).count;
  const inventoryUrl=new URL(endpoint);inventoryUrl.search=new URLSearchParams({where:'1=1',returnIdsOnly:'true',f:'json'}).toString();
  const inventory=z.object({objectIdFieldName:z.string().min(1),objectIds:z.array(z.number().int().safe())}).parse(await read(inventoryUrl));
  const inventoryIds=new Set(inventory.objectIds);
  if(inventoryIds.size!==inventory.objectIds.length||count!==inventory.objectIds.length)throw Error('Source inventory is incomplete or repeats feature IDs.');
  const result:Feature[]=[];
  for(let offset=0;offset<inventory.objectIds.length;offset+=100){
    const ids=inventory.objectIds.slice(offset,offset+100),url=new URL(endpoint);
    url.search=new URLSearchParams({objectIds:ids.join(','),outFields:'*',returnGeometry:'true',outSR:'4326',f:'geojson'}).toString();
    const {page,normalized}=features(await read(url),{...config,idProperty:inventory.objectIdFieldName});
    const requested=new Set(ids.map(String));
    if(page.exceededTransferLimit||normalized.length!==ids.length||new Set(normalized.map(item=>item.id)).size!==ids.length||
      normalized.some(item=>!requested.has(item.id)))throw Error('Source returned an incomplete feature page.');
    result.push(...normalized);
  }
  const after=z.object({objectIds:z.array(z.number().int().safe())}).parse(await read(inventoryUrl));
  if(after.objectIds.length!==inventory.objectIds.length||new Set(after.objectIds).size!==after.objectIds.length||after.objectIds.some(id=>!inventoryIds.has(id)))
    throw Error('The source inventory changed during refresh.');
  if(z.object({count:z.number().int().nonnegative()}).parse(await read(countUrl)).count!==count)
    throw Error('The source inventory changed during refresh.');
  return result;
};

/** Registry entries describe protocols, never datasets or administrative names.
 * Additional workers can provide other keys through the internal completion
 * boundary without adding dataset-specific branches to this module. */
export const scanningSourceAdapters:ReadonlyMap<string,Loader>=new Map([
  ['geojson-http',geojson],['ogc-api-features',ogc],['arcgis-feature-service',arcgis],
]);
const identityFields=[{key:'idProperty',label:'Stable ID field',format:'TEXT' as const,required:false},
  {key:'nameProperty',label:'Name field',format:'TEXT' as const,required:false}];
export const scanningSourceCapabilities=[
  {key:'geojson-file',label:'GeoJSON file upload',kind:'STRUCTURED_FILE',mode:'UPLOAD',fields:identityFields},
  ...[...scanningSourceAdapters.keys()].map(key=>({key,
    label:key==='geojson-http'?'GeoJSON over HTTPS':key==='ogc-api-features'?'OGC API Features':'ArcGIS Feature Service',
    kind:key==='geojson-http'?'STRUCTURED_FILE':'LIVE_SERVICE',mode:'HTTP',
    fields:[{key:'url',label:'Source URL',format:'URL',required:true},...identityFields]})),
];
export function validateScanningSourceAdapter(adapter:Adapter){
  if(scanningSourceAdapters.has(adapter.key))publicSourceUrl(configuration.parse(adapter.config).url);
}
export async function acquireScanningSource(adapter:Adapter,signal:AbortSignal,read:SourceRead=readPublicSource){
  const loader=scanningSourceAdapters.get(adapter.key);if(!loader)throw Error(`Source adapter is not installed: ${adapter.key}`);
  const config=configuration.parse(adapter.config),pages:Array<{url:string;sha256:string;byteSize:number}>=[];
  let bytes=0;
  const values=await loader({config,read:async url=>{
    signal.throwIfAborted();const doc=await read(publicSourceUrl(url),signal);bytes+=doc.byteSize;
    if(bytes>64*1024**2||pages.length>=10_000)throw Error('Source refresh exceeds its acquisition budget; keep the previous snapshot.');
    pages.push({url:url.href,sha256:doc.sha256,byteSize:doc.byteSize});return doc.value;
  }});
  const id='00000000-0000-4000-8000-000000000001',acquiredAt=new Date().toISOString();
  const sha256=discoveryDigest({adapter,pages,features:values});
  signal.throwIfAborted();
  const acquisition={kind:'HTTP' as const,pages};
  const checked=ScanningSourceRefreshCompleteRequestSchema.parse({requestId:id,snapshotId:id,sha256,acquiredAt,features:values,acquisition});
  return {features:checked.features,sha256,acquiredAt,sourceVersion:sha256,acquisition};
}
