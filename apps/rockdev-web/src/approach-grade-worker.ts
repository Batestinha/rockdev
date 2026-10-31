import {ApproachNetworkManifestSchema} from '@topomare/rockdev-contracts';
import {z} from 'zod';
import {verifyApproachShardBlob} from './approach-network-worker-core.js';

const input=z.object({manifest:ApproachNetworkManifestSchema,shardId:z.string().max(240),blob:z.instanceof(Blob),
  wanted:z.array(z.string().max(240)).max(100_000)}).strict();
const worker=self as unknown as {onmessage:((event:MessageEvent)=>void)|null;postMessage:(value:unknown)=>void};
worker.onmessage=event=>{void (async()=>{
  const request=input.parse(event.data),wanted=new Set(request.wanted);
  const shard=await verifyApproachShardBlob(request.manifest,request.shardId,request.blob);
  worker.postMessage({edges:shard.edges.filter(edge=>wanted.has(edge.edgeId))});
})().catch(error=>worker.postMessage({error:error instanceof Error?error.message:'Invalid approach grade evidence'}));};
