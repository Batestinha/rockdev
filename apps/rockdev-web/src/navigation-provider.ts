import {apiRequest} from '@topomare/rockdev-web-ui';
import {offlineNavigationRoute} from '@topomare/rockexplorer/map/offline-navigation';
import {canonicalJson,type NavigationRequest} from '@topomare/rockdev-contracts';
import {installedNavigationDatasets,navigationCovers,readNavigationAsset} from './navigation-storage.js';
import type {NavigationProvider} from './navigation-controller.js';

export async function boundedRouteBytes(response:Response):Promise<Uint8Array>{
  if(!response.body)throw Error('Routing returned no response');
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];let length=0;
  try{for(;;){const chunk=await reader.read();if(chunk.done)break;length+=chunk.value.length;
    if(length>4*1024**2)throw Error('Route exceeds its response bound');chunks.push(chunk.value);}}
  finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
  const bytes=new Uint8Array(length);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}return bytes;
}
export {abortableNavigation} from '@topomare/rockexplorer/map/offline-navigation';
export function createNavigationProvider(online:()=>boolean):NavigationProvider {
  let active:AbortController|undefined;
  const verified=new Map<string,string>();
  const stop=()=>{active?.abort();active=undefined;};
  return {stop,async route(request:NavigationRequest,caller:AbortSignal){
    stop();const controller=new AbortController();active=controller;
    const signal=AbortSignal.any([caller,controller.signal,AbortSignal.timeout(90_000)]);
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
      // Verify the whole area on first use after a cold start. Every graph tile
      // used by the worker is still checked again, including during a reroute.
      const identity=canonicalJson(area.dataset);
      if(verified.get(area.id)!==identity){
        for(const asset of area.dataset.assets){signal.throwIfAborted();await readNavigationAsset(area.id,asset.path);}
        verified.set(area.id,identity);
      }
      return await offlineNavigationRoute(request,signal,area,()=>new Worker(new URL('./navigation-worker.ts',import.meta.url),{type:'module'}));
    }finally{if(active===controller)active=undefined;}
  }};
}
