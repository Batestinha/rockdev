import {apiRequest} from '@topomare/rockdev-web-ui';
import {RouteTransportError,boundedRouteBytes,createNavigationProvider as createSharedNavigationProvider} from '@topomare/rockexplorer/map/navigation-provider';
import {canonicalJson} from '@topomare/rockdev-contracts';
import {installedNavigationDatasets,readNavigationAsset} from './navigation-storage.js';
import type {NavigationProvider} from './navigation-controller.js';

/** Rockdev contributes its authenticated API and its OPFS navigation store; the routing policy is shared. */
export function createNavigationProvider(online:()=>boolean):NavigationProvider {
  // Verify a whole area on first use after a cold start. Every graph tile the
  // worker reads is still checked again, including during a reroute.
  const verified=new Map<string,string>();
  return createSharedNavigationProvider({online,
    async requestRoute(request,signal){
      const response=await apiRequest('/v4/rockdev/navigation/route',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(request),signal});
      if(!response.ok){await response.body?.cancel().catch(()=>undefined);throw new RouteTransportError(response.status);}
      return boundedRouteBytes(response);
    },
    offline:{
      areas:installedNavigationDatasets,
      async verify(area,signal){
        const identity=canonicalJson(area.dataset);if(verified.get(area.id)===identity)return;
        for(const asset of area.dataset.assets){signal.throwIfAborted();await readNavigationAsset(area.id,asset.path);}
        verified.set(area.id,identity);
      },
      createWorker:()=>new Worker(new URL('./navigation-worker.ts',import.meta.url),{type:'module'}),
    }});
}
