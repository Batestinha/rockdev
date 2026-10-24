import {matchApproachNetwork} from './approach-combined-network.js';
import {z} from 'zod';
import {ApproachCoordinateSchema,ApproachNetworkBindingSchema,ApproachNetworkManifestSchema,
  ApproachNetworkShardSchema,ApproachSnapError,ApproachSnapRadiusSchema,approachNetworkShardsForAnchors,
  canonicalJson,snapApproach,PathNetworkSectionSchema,PathNetworkUpsertSchema,type ApproachNetworkManifest,type ApproachNetworkShard} from '@topomare/rockdev-contracts';
import {IncrementalSha256} from './sha256-incremental.js';

export const ApproachWorkerInputSchema=z.object({requestId:z.string().uuid(),network:ApproachNetworkBindingSchema,
  manifest:ApproachNetworkManifestSchema,anchors:z.array(ApproachCoordinateSchema).min(2).max(128),
  radiusMetres:ApproachSnapRadiusSchema,paths:z.array(PathNetworkSectionSchema).max(200).default([]),pathEdits:z.array(PathNetworkUpsertSchema).max(128).default([])}).strict();
export type ApproachWorkerInput=z.infer<typeof ApproachWorkerInputSchema>;
export function approachBytesDigest(bytes:Uint8Array){return new IncrementalSha256().update(bytes).digestHex();}
const verified=new Map<string,{size:number;shard:ApproachNetworkShard}>();let verifiedBytes=0;
export async function verifyApproachShardBlob(manifest:ApproachNetworkManifest,shardId:string,blob:Blob){
  const descriptor=manifest.shards.find(s=>s.shardId===shardId);
  if(!descriptor||blob.size!==descriptor.byteSize||blob.size>16_777_216)throw Error('Saved approach shard differs from its descriptor');
  const bytes=new Uint8Array(await blob.arrayBuffer());
  if(approachBytesDigest(bytes)!==descriptor.sha256)throw Error('Saved approach shard checksum differs');
  const cached=verified.get(descriptor.sha256);if(cached&&cached.shard.releaseId===manifest.releaseId&&cached.shard.shardId===shardId&&canonicalJson(cached.shard.bounds)===canonicalJson(descriptor.bounds))return cached.shard;
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes),shard=ApproachNetworkShardSchema.parse(JSON.parse(text));
  if(shard.releaseId!==manifest.releaseId||shard.shardId!==shardId||canonicalJson(shard.bounds)!==canonicalJson(descriptor.bounds))
    throw Error('Saved approach shard belongs to a different release or extent');
  while(verifiedBytes+bytes.length>64*1024**2&&verified.size){const key=verified.keys().next().value!;verifiedBytes-=verified.get(key)!.size;verified.delete(key);}
  verified.set(descriptor.sha256,{size:bytes.length,shard});verifiedBytes+=bytes.length;return shard;
}
export async function runApproachWorker(input:unknown,files:readonly {shardId:string;blob:Blob}[]){
  const request=ApproachWorkerInputSchema.parse(input),{manifest,network}=request;
  if(manifest.releaseId!==network.releaseId||approachBytesDigest(new TextEncoder().encode(canonicalJson(manifest)))!==network.manifestSha256)
    throw Error('Saved approach manifest checksum differs');
  const selection=approachNetworkShardsForAnchors(manifest,request.anchors);
  if(selection.length>256||selection.reduce((sum,s)=>sum+s.byteSize,0)>64*1024**2)
    throw new ApproachSnapError('SEARCH_LIMIT','Choose shorter Follow sections or a smaller saved area.');
  if(files.length!==selection.length||new Set(files.map(f=>f.shardId)).size!==files.length||
    selection.some(s=>!files.some(f=>f.shardId===s.shardId)))
    throw new ApproachSnapError('MISSING_COVERAGE','Save the network coverage for these anchors, or explicitly switch to Free.');
  const shards:ApproachNetworkShard[]=[];
  for(const descriptor of selection)shards.push(await verifyApproachShardBlob(manifest,descriptor.shardId,files.find(f=>f.shardId===descriptor.shardId)!.blob));
  if(request.paths.length)return {requestId:request.requestId,...matchApproachNetwork(shards,network,request.anchors,request.radiusMetres,request.paths,request.pathEdits)};
  const result=snapApproach(shards,request.anchors,request.radiusMetres);
  if(result.coordinates.length>16_384||result.steps.length>8192)
    throw new ApproachSnapError('SEARCH_LIMIT','Split this path into shorter Follow sections.');
  const section={mode:'FOLLOW' as const,network,radiusMetres:request.radiusMetres,anchors:request.anchors,steps:result.steps,coordinates:result.coordinates,connectors:result.connectors};
  return {requestId:request.requestId,section,sections:[section],pathEdits:request.pathEdits,distanceMetres:result.distanceMetres};
}
