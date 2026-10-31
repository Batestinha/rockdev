import {ApproachNetworkEdgeSchema,type ApproachNetworkEdge,type ApproachNetworkManifest} from '@topomare/rockdev-contracts';

/** Card metrics never decode or hash network shards on the map's UI thread. */
export class ApproachGradeReader {
  private worker=new Worker(new URL('./approach-grade-worker.ts',import.meta.url),{type:'module'});
  private cancel:(()=>void)|undefined;
  read(manifest:ApproachNetworkManifest,shardId:string,blob:Blob,wanted:ReadonlySet<string>,signal:AbortSignal):Promise<ApproachNetworkEdge[]>{
    signal.throwIfAborted();
    if(this.cancel)throw Error('An approach grade read is already running');
    return new Promise((resolve,reject)=>{
      const finish=()=>{signal.removeEventListener('abort',abort);this.cancel=undefined;this.worker.onmessage=null;this.worker.onerror=null;};
      const abort=()=>{finish();reject(new DOMException('Approach metrics cancelled','AbortError'));};
      this.cancel=abort;
      this.worker.onmessage=event=>{finish();try{
        if(event.data?.error)throw Error(String(event.data.error));
        resolve(ApproachNetworkEdgeSchema.array().max(100_000).parse(event.data?.edges));
      }catch(error){reject(error);}};
      this.worker.onerror=()=>{finish();reject(Error('Approach grade evidence could not be read'));};
      signal.addEventListener('abort',abort,{once:true});
      this.worker.postMessage({manifest,shardId,blob,wanted:[...wanted]});
    });
  }
  dispose(){this.cancel?.();this.worker.terminate();}
}
