import {z} from 'zod';
import {ApproachCoordinateSchema,ApproachNetworkBindingSchema,ApproachNetworkManifestSchema,
  ApproachNetworkShardSchema,ApproachSnapError,ApproachSnapRadiusSchema,approachNetworkShardsForAnchors,
  canonicalJson,snapApproach,type ApproachNetworkManifest,type ApproachNetworkShard} from '@topomare/rockdev-contracts';
import {IncrementalSha256} from './sha256-incremental.js';

export const ApproachWorkerInputSchema=z.object({requestId:z.string().uuid(),network:ApproachNetworkBindingSchema,
  manifest:ApproachNetworkManifestSchema,anchors:z.array(ApproachCoordinateSchema).min(2).max(128),
  radiusMetres:ApproachSnapRadiusSchema}).strict();
export type ApproachWorkerInput=z.infer<typeof ApproachWorkerInputSchema>;
export function approachBytesDigest(bytes:Uint8Array){return new IncrementalSha256().update(bytes).digestHex();}
export async function verifyApproachShardBlob(manifest:ApproachNetworkManifest,shardId:string,blob:Blob){
  const descriptor=manifest.shards.find(s=>s.shardId===shardId);
  if(!descriptor||blob.size!==descriptor.byteSize||blob.size>16_777_216)throw Error('Saved approach shard differs from its descriptor');
  const bytes=new Uint8Array(await blob.arrayBuffer());
  if(approachBytesDigest(bytes)!==descriptor.sha256)throw Error('Saved approach shard checksum differs');
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes),shard=ApproachNetworkShardSchema.parse(JSON.parse(text));
  if(shard.releaseId!==manifest.releaseId||shard.shardId!==shardId||canonicalJson(shard.bounds)!==canonicalJson(descriptor.bounds))
    throw Error('Saved approach shard belongs to a different release or extent');
  return shard;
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
  const result=snapApproach(shards,request.anchors,request.radiusMetres);
  if(result.coordinates.length>16_384||result.steps.length>8192)
    throw new ApproachSnapError('SEARCH_LIMIT','Split this path into shorter Follow sections.');
  return {requestId:request.requestId,section:{mode:'FOLLOW' as const,network,radiusMetres:request.radiusMetres,
    anchors:request.anchors,steps:result.steps,coordinates:result.coordinates,connectors:result.connectors},distanceMetres:result.distanceMetres};
}
