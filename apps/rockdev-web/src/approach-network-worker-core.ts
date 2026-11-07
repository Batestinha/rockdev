import {matchApproachNetwork} from './approach-combined-network.js';
import {z} from 'zod';
import {ApproachCoordinateSchema,ApproachNetworkBindingSchema,ApproachNetworkManifestSchema,
  ApproachNetworkShardSchema,ApproachSnapError,ApproachSnapRadiusSchema,approachNetworkShardsForAnchors,
  canonicalJson,classifyApproachAnchors,followApproachAnchors,projectApproachAnchors,routeApproachAnchors,SNAP_TO_PATH_METRES,joinApproachCoordinates,approachLength,
  type ApproachCoordinate,type ApproachNetworkEdge,type ApproachSection,PathNetworkSectionSchema,PathNetworkUpsertSchema,type ApproachNetworkManifest,type ApproachNetworkShard} from '@topomare/rockdev-contracts';
import {IncrementalSha256} from './sha256-incremental.js';

export const ApproachWorkerInputSchema=z.object({requestId:z.string().uuid(),network:ApproachNetworkBindingSchema,
  manifest:ApproachNetworkManifestSchema,anchors:z.array(ApproachCoordinateSchema).min(2).max(128),
  radiusMetres:ApproachSnapRadiusSchema,paths:z.array(PathNetworkSectionSchema).max(200).default([]),pathEdits:z.array(PathNetworkUpsertSchema).max(128).default([]),
  anchorModes:z.array(z.enum(['AUTO','SNAP','NEW'])).max(128).optional()}).strict();
/** An automatic point snaps to a mapped path only this close; farther points start new trail. The rule is Rockexplorer's, shared with source imports. */
export {SNAP_TO_PATH_METRES};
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
  const pathEdges:ApproachNetworkEdge[]=request.paths.flatMap(p=>p.coordinates.slice(1).map((c,i)=>({edgeId:`rd:${p.metadata.segmentId}:${i}`,wayId:'1',fromNode:'a',toNode:'b',
    nodeIds:['a','b'],coordinates:[p.coordinates[i]!,c],direction:'BOTH' as const,tags:{highway:'path'}}))).filter(e=>approachLength(e.coordinates)>0);
  const nearby=[...shards.flatMap(s=>s.edges),...pathEdges];
  // Each point either snaps to the nearest mapped path or starts new trail; an explicit choice wins.
  // The shared rules decide: consecutive snapped points route as Follow sections, the rest stays
  // as drawn (the editor attaches the author's path metadata to those new-trail legs).
  const projections=projectApproachAnchors(request.anchors,nearby);
  const anchorKinds=classifyApproachAnchors(projections,request.radiusMetres,request.anchorModes);
  const snapLinks:[ApproachCoordinate,ApproachCoordinate][]=request.anchors.flatMap((point,i)=>{const p=projections[i];
    return anchorKinds[i]==='SNAP'&&p&&p.distance<=request.radiusMetres&&p.distance>.5?[[point,p.coordinate] as [ApproachCoordinate,ApproachCoordinate]]:[];});
  let pathEdits=request.pathEdits;
  const sections=routeApproachAnchors({anchors:request.anchors,kinds:anchorKinds,follow:anchors=>{
    // Shared RockDev trails join the same search; their junction edits accumulate across the runs of one drawing.
    if(request.paths.length){const r=matchApproachNetwork(shards,network,anchors,request.radiusMetres,request.paths,pathEdits);pathEdits=r.pathEdits;return r.sections as ApproachSection[];}
    return [followApproachAnchors(shards,network,anchors,request.radiusMetres)];
  }});
  const coordinates=joinApproachCoordinates(sections.map(s=>s.coordinates));
  const section:ApproachSection=sections.length===1?sections[0]!:{mode:'FREE',coordinates};
  return {requestId:request.requestId,section,sections,pathEdits,distanceMetres:approachLength(coordinates),anchorKinds,snapLinks};
}
