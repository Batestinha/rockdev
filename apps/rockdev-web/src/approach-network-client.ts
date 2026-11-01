import {listSharedPaths} from './path-network-api.js';
import {z} from 'zod';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {ApproachSectionSchema,PathNetworkUpsertSchema,type PathNetworkEdit,type PathNetworkSection,ApproachNetworkBindingSchema,ApproachNetworkManifestSchema,ApproachSnapError,
  approachNetworkShardsForAnchors,canonicalJson,ApproachCoordinateSchema,type ApproachCoordinate,type ApproachNetworkManifest} from '@topomare/rockdev-contracts';
import {ApproachWorkerInputSchema,type ApproachWorkerInput} from './approach-network-worker-core.js';
import {ApproachGradeReader} from './approach-grade-reader.js';
import {approachEdgeKey,type ApproachSection,type ApproachNetworkEdge} from '@topomare/rockdev-contracts';
import {savedApproachNetwork,savedApproachShard} from './approach-network-offline.js';
const NETWORK_CACHE='topomare-rockdev-authoring-network-v1';
const binding=z.object({network:ApproachNetworkBindingSchema.nullable()}).strict();
const reply=z.discriminatedUnion('type',[
  z.object({type:z.literal('COMPLETE'),requestId:z.string().uuid(),section:ApproachSectionSchema,sections:z.array(ApproachSectionSchema).min(1).max(128),pathEdits:z.array(PathNetworkUpsertSchema).max(128),distanceMetres:z.number().finite().nonnegative(),
    anchorKinds:z.array(z.enum(['SNAP','NEW'])).max(128).optional(),snapLinks:z.array(z.tuple([ApproachCoordinateSchema,ApproachCoordinateSchema])).max(128).optional()}).strict(),
  z.object({type:z.literal('ERROR'),requestId:z.string().uuid(),code:z.enum(['MISSING_COVERAGE','NO_EDGE_WITHIN_RADIUS','DISCONNECTED','SEARCH_LIMIT','INVALID_NETWORK']),message:z.string().max(2000),anchorIndex:z.number().int().min(0).max(127).optional(),distanceMetres:z.number().finite().nonnegative().optional()}).strict(),
]);
async function boundedBytes(response:Response,maximum:number){
  if(!response.ok)throw new ApproachSnapError('MISSING_COVERAGE','Network coverage is unavailable. Keep the draft and restore its saved area, or choose Free.');
  const declared=response.headers.get('content-length');
  if(declared!==null&&(!Number.isSafeInteger(Number(declared))||Number(declared)>maximum))throw Error('Authoring network response exceeds its bound');
  const reader=response.body?.getReader();if(!reader)throw Error('Authoring network response has no body');
  const chunks:Uint8Array[]=[];let count=0;
  try{for(;;){const next=await reader.read();if(next.done)break;count+=next.value.byteLength;
    if(count>maximum)throw Error('Authoring network response exceeds its bound');chunks.push(next.value);}
  }finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
  const bytes=new Uint8Array(count);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}return bytes;
}
const decode=(bytes:Uint8Array):unknown=>JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
const cacheKey=(sha:string)=>new Request(`${location.origin}/__rockdev_authoring_network/${sha}.json`);
async function bytesDigest(bytes:Uint8Array){
  const digest=await crypto.subtle.digest('SHA-256',bytes.slice().buffer);
  return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}
async function frozenBytes(path:string,sha:string,maximum:number,signal?:AbortSignal){
  const cache=await caches.open(NETWORK_CACHE),key=cacheKey(sha),saved=await cache.match(key);
  if(saved){const bytes=await boundedBytes(saved,maximum);if(await bytesDigest(bytes)===sha){signal?.throwIfAborted();return bytes;}await cache.delete(key);}
  const bytes=await boundedBytes(await apiRequest(path,{cache:'no-store',redirect:'error',
    signal:signal?AbortSignal.any([signal,AbortSignal.timeout(30_000)]):AbortSignal.timeout(30_000)}),maximum);
  if(await bytesDigest(bytes)!==sha)throw Error('Authoring network checksum differs from its pinned release');
  signal?.throwIfAborted();
  // Cache OSM bytes only. Never persist authentication headers or responses.
  await cache.put(key,new Response(bytes,{headers:{'content-type':'application/json'}}));return bytes;
}
export async function loadCurrentApproachNetwork(signal?:AbortSignal){
  const response=await apiRequest('/v3/rockdev/access/network',{cache:'no-store',redirect:'error',...(signal?{signal}:{})});
  return binding.parse(decode(await boundedBytes(response,4096))).network;
}
export async function loadApproachManifest(network:z.infer<typeof ApproachNetworkBindingSchema>,signal?:AbortSignal):Promise<ApproachNetworkManifest>{
  ApproachNetworkBindingSchema.parse(network);
  const saved=savedApproachNetwork(network.manifestSha256);if(saved)return saved;
  const manifest=ApproachNetworkManifestSchema.parse(decode(await frozenBytes(`/v3/rockdev/access/networks/${encodeURIComponent(network.releaseId)}/manifest`,network.manifestSha256,8*1024**2,signal)));
  if(manifest.releaseId!==network.releaseId||await bytesDigest(new TextEncoder().encode(canonicalJson(manifest)))!==network.manifestSha256)
    throw Error('Authoring network manifest differs from its binding');return manifest;
}
/** Resolve grades from each section's retained release, never the latest OSM snapshot. */
export async function loadApproachGradeEdges(sections:readonly ApproachSection[],online:boolean,signal:AbortSignal){
  let reader:ApproachGradeReader|undefined;
  try{
  const edges=new Map<string,ApproachNetworkEdge>(),read=new Set<string>();let bytes=0;
  const wantedByRelease=new Map<string,Set<string>>();
  for(const section of sections)if(section.mode==='FOLLOW'){
    const wanted=wantedByRelease.get(section.network.manifestSha256)??new Set<string>();
    for(const step of section.steps)wanted.add(step.edgeId);wantedByRelease.set(section.network.manifestSha256,wanted);
  }
  for(const section of sections){if(section.mode!=='FOLLOW')continue;
    try{
      const manifest=online?await loadApproachManifest(section.network,signal):savedApproachNetwork(section.network.manifestSha256);
      if(!manifest)continue;
      const wanted=wantedByRelease.get(section.network.manifestSha256)!;
      for(const descriptor of approachNetworkShardsForAnchors(manifest,section.anchors)){
        const key=section.network.manifestSha256+':'+descriptor.shardId;if(read.has(key))continue;
        if(read.size>=64||bytes+descriptor.byteSize>32*1024**2)throw Error('Approach grade evidence exceeds its read budget');
        read.add(key);bytes+=descriptor.byteSize;signal.throwIfAborted();
        const saved=savedApproachShard(section.network.manifestSha256,descriptor.shardId);
        const blob=saved??(online?new Blob([await frozenBytes(`/v3/rockdev/access/networks/${encodeURIComponent(section.network.releaseId)}/shards/${encodeURIComponent(descriptor.shardId)}`,
          descriptor.sha256,descriptor.byteSize,signal)],{type:'application/json'}):undefined);
        if(!blob)continue;
        reader??=new ApproachGradeReader();
        for(const edge of await reader.read(manifest,descriptor.shardId,blob,wanted,signal)){
          // Keep all traversed edges needed by this or another section in the same release.
          if(wanted.has(edge.edgeId))
            edges.set(approachEdgeKey(section.network.releaseId,section.network.manifestSha256,edge.edgeId),edge);
        }
      }
    }catch{signal.throwIfAborted();/* Missing evidence remains explicitly ungraded. */}
  }
  return edges;
  }finally{reader?.dispose();}
}
export class ApproachNetworkClient{
  private readonly worker=new Worker(new URL('./approach-network-worker.ts',import.meta.url),{type:'module'});
  private disposed=false;
  private paths?:{center:ApproachCoordinate;value:Promise<PathNetworkSection[]>};
  private sharedPaths(anchors:ApproachCoordinate[]){
    if(this.retainedPaths)return Promise.resolve([...this.retainedPaths]);
    if(!this.paths||anchors.some(p=>Math.abs(p[0]-this.paths!.center[0])>.009||Math.abs(p[1]-this.paths!.center[1])>.009)){
      const center:ApproachCoordinate=[anchors.reduce((n,p)=>n+p[0],0)/anchors.length,anchors.reduce((n,p)=>n+p[1],0)/anchors.length];
      this.paths={center,value:listSharedPaths(center).then(page=>{if(page.nextCursor)throw new ApproachSnapError('SEARCH_LIMIT','Too many shared trails nearby. Choose a smaller section.');return page.sections;})};
    }return this.paths.value;
  }
  private readonly pending=new Map<string,{resolve:(value:z.infer<typeof reply>&{type:'COMPLETE'})=>void;reject:(error:Error)=>void}>();
  constructor(private readonly retainedPaths?:readonly PathNetworkSection[]){
    this.worker.onmessage=(event:MessageEvent)=>{
      const result=reply.safeParse(event.data);
      if(!result.success){this.failAll(new Error('The authoring worker returned an invalid response'));return;}
      const request=this.pending.get(result.data.requestId);if(!request)return;this.pending.delete(result.data.requestId);
      if(result.data.type==='COMPLETE')request.resolve(result.data);
      else request.reject(result.data.code==='INVALID_NETWORK'?new Error(result.data.message):new ApproachSnapError(result.data.code,result.data.message,result.data.anchorIndex,result.data.distanceMetres));
    };
    this.worker.onerror=()=>this.failAll(new Error('The authoring worker failed. Keep the draft and retry.'));
  }
  private failAll(error:Error){for(const entry of this.pending.values())entry.reject(error);this.pending.clear();}
  async snap(network:z.infer<typeof ApproachNetworkBindingSchema>,anchors:ApproachCoordinate[],radiusMetres:number,signal?:AbortSignal,pathEdits:PathNetworkEdit['upserts']=[],anchorModes?:('AUTO'|'SNAP'|'NEW')[]){
    if(this.disposed)throw Error('The approach editor has closed');
    const [manifest,paths]=await Promise.all([loadApproachManifest(network,signal),this.sharedPaths(anchors)]),input:ApproachWorkerInput=ApproachWorkerInputSchema.parse({requestId:crypto.randomUUID(),network,manifest,anchors,radiusMetres,paths,pathEdits,...(anchorModes?{anchorModes}:{})});
    const selected=approachNetworkShardsForAnchors(manifest,anchors);
    if(selected.length>256||selected.reduce((sum,s)=>sum+s.byteSize,0)>64*1024**2)
      throw new ApproachSnapError('SEARCH_LIMIT','Split the path into shorter Follow sections or save a smaller area.');
    const files:{shardId:string;blob:Blob}[]=[];
    for(const shard of selected){const saved=savedApproachShard(network.manifestSha256,shard.shardId);
      const blob=saved??new Blob([await frozenBytes(`/v3/rockdev/access/networks/${encodeURIComponent(network.releaseId)}/shards/${encodeURIComponent(shard.shardId)}`,shard.sha256,shard.byteSize,signal)],{type:'application/json'});
      files.push({shardId:shard.shardId,blob});}
    signal?.throwIfAborted();if(this.disposed)throw Error('The approach editor has closed');
    return new Promise<z.infer<typeof reply>&{type:'COMPLETE'}>((resolve,reject)=>{
      const abort=()=>{this.pending.delete(input.requestId);reject(new DOMException('Approach preview cancelled','AbortError'));};
      const finish=()=>signal?.removeEventListener('abort',abort);
      this.pending.set(input.requestId,{resolve:value=>{finish();resolve(value);},reject:error=>{finish();reject(error);}});
      signal?.addEventListener('abort',abort,{once:true});this.worker.postMessage({input,files});
    });
  }
  dispose(){if(this.disposed)return;this.disposed=true;this.worker.terminate();this.failAll(new Error('The approach editor has closed'));}
}
