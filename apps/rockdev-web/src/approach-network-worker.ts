import {ApproachSnapError} from '@topomare/rockdev-contracts';
import {runApproachWorker} from './approach-network-worker-core.js';
const worker=self as unknown as {onmessage:((event:MessageEvent)=>void)|null;postMessage:(message:unknown)=>void};
worker.onmessage=event=>{
  const message=event.data as {input?:unknown;files?:{shardId:string;blob:Blob}[]};
  const requestId=(message?.input as {requestId?:unknown}|undefined)?.requestId;
  void runApproachWorker(message?.input,message?.files??[]).then(result=>worker.postMessage({type:'COMPLETE',...result}),
    error=>worker.postMessage({type:'ERROR',requestId,code:error instanceof ApproachSnapError?error.code:'INVALID_NETWORK',
      ...(error instanceof ApproachSnapError&&error.anchorIndex!==undefined?{anchorIndex:error.anchorIndex}:{}),
      ...(error instanceof ApproachSnapError&&error.distanceMetres!==undefined?{distanceMetres:error.distanceMetres}:{}),
      message:error instanceof Error?error.message:'The authoring network could not be verified'}));
};
