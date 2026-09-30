import {z} from 'zod';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {ApproachFollowSectionSchema,ApproachNetworkBindingSchema,ApproachNetworkManifestSchema,ApproachSnapError,
  approachNetworkShardsForAnchors,canonicalJson,type ApproachCoordinate,type ApproachNetworkManifest} from '@topomare/rockdev-contracts';
import {ApproachWorkerInputSchema,approachBytesDigest,type ApproachWorkerInput} from './approach-network-worker-core.js';
import {savedApproachNetwork,savedApproachShard} from './approach-network-offline.js';
const NETWORK_CACHE='topomare-rockdev-authoring-network-v1';
const binding=z.object({network:ApproachNetworkBindingSchema.nullable()}).strict();
const reply=z.discriminatedUnion('type',[
  z.object({type:z.literal('COMPLETE'),requestId:z.string().uuid(),section:ApproachFollowSectionSchema,distanceMetres:z.number().finite().nonnegative()}).strict(),
  z.object({type:z.literal('ERROR'),requestId:z.string().uuid(),code:z.enum(['MISSING_COVERAGE','NO_EDGE_WITHIN_RADIUS','DISCONNECTED','SEARCH_LIMIT','INVALID_NETWORK']),message:z.string().max(2000)}).strict(),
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
async function frozenBytes(path:string,sha:string,maximum:number,signal?:AbortSignal){
  const cache=await caches.open(NETWORK_CACHE),key=cacheKey(sha),saved=await cache.match(key);
  if(saved){const bytes=await boundedBytes(saved,maximum);if(approachBytesDigest(bytes)===sha)return bytes;await cache.delete(key);}
  const bytes=await boundedBytes(await apiRequest(path,{cache:'no-store',redirect:'error',
    signal:signal?AbortSignal.any([signal,AbortSignal.timeout(30_000)]):AbortSignal.timeout(30_000)}),maximum);
  if(approachBytesDigest(bytes)!==sha)throw Error('Authoring network checksum differs from its pinned release');
  // Cache OSM bytes only. Never persist authentication headers or responses.
  await cache.put(key,new Response(bytes,{headers:{'content-type':'application/json'}}));return bytes;
}
export async function loadCurrentApproachNetwork(signal?:AbortSignal){
  const response=await apiRequest('/v2/rockdev/access/network',{cache:'no-store',redirect:'error',...(signal?{signal}:{})});
  return binding.parse(decode(await boundedBytes(response,4096))).network;
}
export async function loadApproachManifest(network:z.infer<typeof ApproachNetworkBindingSchema>,signal?:AbortSignal):Promise<ApproachNetworkManifest>{
  ApproachNetworkBindingSchema.parse(network);
  const saved=savedApproachNetwork(network.manifestSha256);if(saved)return saved;
  const manifest=ApproachNetworkManifestSchema.parse(decode(await frozenBytes(`/v2/rockdev/access/networks/${encodeURIComponent(network.releaseId)}/manifest`,network.manifestSha256,8*1024**2,signal)));
  if(manifest.releaseId!==network.releaseId||approachBytesDigest(new TextEncoder().encode(canonicalJson(manifest)))!==network.manifestSha256)
    throw Error('Authoring network manifest differs from its binding');return manifest;
}
export class ApproachNetworkClient{
  private readonly worker=new Worker(new URL('./approach-network-worker.ts',import.meta.url),{type:'module'});
  private disposed=false;
  private readonly pending=new Map<string,{resolve:(value:z.infer<typeof reply>&{type:'COMPLETE'})=>void;reject:(error:Error)=>void}>();
  constructor(){
    this.worker.onmessage=(event:MessageEvent)=>{
      const result=reply.safeParse(event.data);
      if(!result.success){this.failAll(new Error('The authoring worker returned an invalid response'));return;}
      const request=this.pending.get(result.data.requestId);if(!request)return;this.pending.delete(result.data.requestId);
      if(result.data.type==='COMPLETE')request.resolve(result.data);
      else request.reject(result.data.code==='INVALID_NETWORK'?new Error(result.data.message):new ApproachSnapError(result.data.code,result.data.message));
    };
    this.worker.onerror=()=>this.failAll(new Error('The authoring worker failed. Keep the draft and retry.'));
  }
  private failAll(error:Error){for(const entry of this.pending.values())entry.reject(error);this.pending.clear();}
  async snap(network:z.infer<typeof ApproachNetworkBindingSchema>,anchors:ApproachCoordinate[],radiusMetres:number,signal?:AbortSignal){
    if(this.disposed)throw Error('The approach editor has closed');
    const manifest=await loadApproachManifest(network,signal),input:ApproachWorkerInput=ApproachWorkerInputSchema.parse({requestId:crypto.randomUUID(),network,manifest,anchors,radiusMetres});
    const selected=approachNetworkShardsForAnchors(manifest,anchors);
    if(selected.length>256||selected.reduce((sum,s)=>sum+s.byteSize,0)>64*1024**2)
      throw new ApproachSnapError('SEARCH_LIMIT','Split the path into shorter Follow sections or save a smaller area.');
    const files:{shardId:string;blob:Blob}[]=[];
    for(const shard of selected){const saved=savedApproachShard(network.manifestSha256,shard.shardId);
      const blob=saved??new Blob([await frozenBytes(`/v2/rockdev/access/networks/${encodeURIComponent(network.releaseId)}/shards/${encodeURIComponent(shard.shardId)}`,shard.sha256,shard.byteSize,signal)],{type:'application/json'});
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
