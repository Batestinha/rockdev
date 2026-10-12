import {apiRequest} from '@topomare/rockdev-web-ui';
import {RouteWasmClient} from 'routewasm/client';
import {valhallaRequest,canonicalJson,type NavigationRequest} from '@topomare/rockdev-contracts';
import {installedNavigationDatasets,navigationCovers,sha256,readNavigationAsset} from './navigation-storage.js';
import type {NavigationProvider} from './navigation-controller.js';

export async function boundedRouteBytes(response:Response):Promise<Uint8Array>{
  if(!response.body)throw Error('Routing returned no response');
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];let length=0;
  try{for(;;){const chunk=await reader.read();if(chunk.done)break;length+=chunk.value.length;
    if(length>4*1024**2)throw Error('Route exceeds its response bound');chunks.push(chunk.value);}}
  finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
  const bytes=new Uint8Array(length);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}return bytes;
}
/** Terminating a worker does not reject the SDK's pending promise. Race every operation. */
export function abortableNavigation<T>(operation:Promise<T>,signal:AbortSignal):Promise<T>{
  signal.throwIfAborted();
  return new Promise<T>((resolve,reject)=>{
    const abort=()=>reject(signal.reason??new DOMException('Navigation stopped','AbortError'));
    signal.addEventListener('abort',abort,{once:true});
    operation.then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
  });
}
export function createNavigationProvider(online:()=>boolean):NavigationProvider {
  let active:AbortController|undefined;
  const verified=new Map<string,string>();
  const stop=()=>{active?.abort();active=undefined;};
  return {stop,async route(request:NavigationRequest,caller:AbortSignal){
    stop();const controller=new AbortController();active=controller;
    const signal=AbortSignal.any([caller,controller.signal,AbortSignal.timeout(90_000)]);
    let worker:Worker|undefined;
    const terminate=()=>worker?.terminate();signal.addEventListener('abort',terminate,{once:true});
    try{
      let onlineFailure:Error|undefined;
      if(online()){
        let response:Response|undefined;
        try{response=await apiRequest('/v4/rockdev/navigation/route',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(request),
          signal:AbortSignal.any([signal,AbortSignal.timeout(20_000)])});}
        catch{signal.throwIfAborted();onlineFailure=Error('Online routing is unavailable and this area is not downloaded');}
        if(response?.ok)return await boundedRouteBytes(response);
        if(response){
          await response.body?.cancel().catch(()=>undefined);
          if(response.status===401)throw Error('Sign in again to calculate a route.');
          if(response.status===403)throw Error('You do not have permission to calculate routes.');
          if(response.status===422)throw Error('No route is available. Check the selected points and travel mode.');
          if(![408,429,502,503,504].includes(response.status))throw Error('Route calculation failed. Please try again.');
          onlineFailure=Error('Online routing is unavailable and this area is not downloaded');
        }
      }
      signal.throwIfAborted();
      const areas=await installedNavigationDatasets(),area=areas.find(item=>navigationCovers(item.dataset,request.origin)&&navigationCovers(item.dataset,request.destination));
      if(!area)throw onlineFailure??Error('Download navigation data covering both points before routing offline');
      const runtimeRoot='/navigation-runtime/'+area.dataset.runtimeSha256+'/';
      const runtime=await fetch(runtimeRoot+'valhalla_wasm.wasm',{signal});
      if(!runtime.ok||Number(runtime.headers.get('content-length')??0)>32*1024**2||await sha256(await runtime.arrayBuffer())!==area.dataset.runtimeSha256)
        throw Error('This navigation area needs a compatible app runtime');
      // Verify the whole area on first use after a cold start. Every graph tile
      // used by the worker is still checked again, including during a reroute.
      const identity=canonicalJson(area.dataset);
      if(verified.get(area.id)!==identity){
        for(const asset of area.dataset.assets){signal.throwIfAborted();await readNavigationAsset(area.id,asset.path);}
        verified.set(area.id,identity);
      }
      worker=new Worker(new URL('./navigation-worker.ts',import.meta.url),{type:'module'});
      // Dynamic loading is asynchronous; do not send init before the SDK has
      // installed its message listener, including on a cold service-worker load.
      await abortableNavigation(new Promise<void>((resolve,reject)=>{
        const ready=(event:MessageEvent)=>{if(event.data?.type==='ROCKDEV_ROUTING_READY'){cleanup();resolve();}};
        const error=(event:ErrorEvent)=>{cleanup();reject(Error(event.message||'Routing worker could not load'));};
        const cleanup=()=>{worker!.removeEventListener('message',ready);worker!.removeEventListener('error',error);};
        worker!.addEventListener('message',ready);worker!.addEventListener('error',error);
      }),signal);
      const client=new RouteWasmClient({worker}),base=new URL('/offline-navigation/'+area.id+'/',location.origin).href;
      await abortableNavigation(client.init({wasmJsUrl:new URL(runtimeRoot+'valhalla_wasm.js',location.origin),configUrl:base+'config.json',
        localesUrl:base+'locales',language:request.language,tileUrlTemplate:base+'{tilePath}',tileCompression:'none',
        datasetId:area.dataset.datasetId,pruneStaleDatasets:false,persistTiles:false,maxTileRetries:3,maxLocalRouteKm:1000,
        valhallaConfig:{maxCacheMB:128,lruHardControl:true,useConnectivity:false}}),signal);
      const status=JSON.parse(await abortableNavigation(client.call<string>('status','{}'),signal)) as {version?:string};
      if(status.version!==area.dataset.engineVersion)throw Error('Routing graph and engine versions differ');
      const result=await abortableNavigation(client.callDetailed<string>('route',JSON.stringify(valhallaRequest(request)),{retries:3}),signal);
      if(result.meta?.missingTiles?.length)throw Error('This route needs graph coverage outside the downloaded area');
      const bytes=new TextEncoder().encode(result.result);if(bytes.length>4*1024**2)throw Error('Route exceeds its response bound');return bytes;
    }finally{signal.removeEventListener('abort',terminate);terminate();if(active===controller)active=undefined;}
  }};
}
