import {FROZEN_MAP_CHANGED,frozenMapLayers} from "./offline-map-layers.js";
import {startTransition,useCallback,useEffect,useState} from 'react';
import {DiscoveryProgressSchema,DiscoveryScanCoverageSchema as DiscoveryCoverageSchema,type DiscoveryProgress,type DiscoveryScanCoverage as DiscoveryCoverage} from '@topomare/rockdev-contracts';
import {apiRequest} from '@topomare/rockdev-web-ui';

// Status belongs to the Discovery panel; coverage belongs to the visible map.
export function useDiscoveryProgress(online:boolean,active:boolean,viewport?:{west:number;south:number;east:number;north:number;zoom:number},coverageEnabled=true,coverageActive=active) {
  const [progress,setProgress]=useState<DiscoveryProgress>(),[coverage,setCoverage]=useState<DiscoveryCoverage>();
  const [progressError,setProgressError]=useState(false),[coverageError,setCoverageError]=useState(false);
  const [revision,setRevision]=useState(0),[now,setNow]=useState(Date.now()),[coverageQuery,setCoverageQuery]=useState<string>();
  const [visible,setVisible]=useState(document.visibilityState!=='hidden');
  useEffect(()=>{const update=()=>setVisible(document.visibilityState!=='hidden');document.addEventListener('visibilitychange',update);
    return()=>document.removeEventListener('visibilitychange',update);},[]);
  useEffect(()=>{if(!online||!visible||(!active&&!coverageActive))return;
    const clock=setInterval(()=>startTransition(()=>setNow(Date.now())),5000);return()=>clearInterval(clock);},[online,visible,active,coverageActive]);
  const refresh=useCallback(()=>setRevision(n=>n+1),[]);
  useEffect(()=>{const mounted=()=>{const pack=frozenMapLayers();if(!online&&pack){setCoverage(pack.coverage);setCoverageQuery(query);setCoverageError(false);}};
    mounted();window.addEventListener(FROZEN_MAP_CHANGED,mounted);return()=>window.removeEventListener(FROZEN_MAP_CHANGED,mounted);},[online]);
  // A country/world camera can exceed the API's 30-degree query limit. Request
  // the mainland intersection so zooming out never switches the grid off.
  const west=Math.max(-9.6,viewport?.west??0),south=Math.max(36.9,viewport?.south??0);
  const east=Math.min(-6.1,viewport?.east??0),north=Math.min(42.2,viewport?.north??0);
  const query=viewport&&east>west&&north>south
    ?new URLSearchParams({west:String(west),south:String(south),east:String(east),north:String(north),zoom:String(viewport.zoom)}).toString():'';
  useEffect(()=>{
    if(!online||!active||!visible)return;
    const c=new AbortController();let timer:ReturnType<typeof setTimeout>;
    const load=async()=>{try{
      const r=await apiRequest('/v5/rockdev/detector/progress?detailContract=7',{signal:c.signal});
      if(!r.ok)throw Error('Progress unavailable');const next=DiscoveryProgressSchema.parse(await r.json());
      if(!c.signal.aborted)startTransition(()=>{setProgress(next);setProgressError(false);setNow(Date.now());});
    }catch{if(!c.signal.aborted)startTransition(()=>setProgressError(true));}
    finally{if(!c.signal.aborted)timer=setTimeout(()=>void load(),5000);}};
    void load();return()=>{c.abort();clearTimeout(timer);};
  },[online,active,visible,revision]);
  useEffect(()=>{
    if(!online||!coverageActive||!visible||!coverageEnabled)return;
    const c=new AbortController();let timer:ReturnType<typeof setTimeout>;
    const load=async()=>{try{
      if(!query){startTransition(()=>{setCoverage(undefined);setCoverageQuery(query);setCoverageError(false);});return;}
      const r=await apiRequest(`/v7/rockdev/detector/coverage?detailContract=8&${query}`,{signal:c.signal});
      if(!r.ok)throw Error('Coverage unavailable');const next=DiscoveryCoverageSchema.parse(await r.json());
      if(!c.signal.aborted)startTransition(()=>{setCoverage(next);setCoverageQuery(query);setCoverageError(false);setNow(Date.now());});
    }catch{if(!c.signal.aborted)startTransition(()=>setCoverageError(true));}
    finally{if(!c.signal.aborted)timer=setTimeout(()=>void load(),15000);}};
    timer=setTimeout(()=>void load(),250);return()=>{c.abort();clearTimeout(timer);};
  },[online,coverageActive,visible,query,revision,coverageEnabled]);
  // Keep the previous cells during a request. Progress polling is independent
  // of the camera, so continuous panning cannot abort worker status updates.
  return {progress,coverage,coverageUpdating:online&&coverageEnabled&&coverageActive&&!coverageError&&coverageQuery!==query,
    error:progressError||coverageError?'Some discovery information could not be refreshed. Last received information is retained.':undefined,
    progressStale:!online||progressError||!progress||now-Date.parse(progress.generatedAt)>60000,
    coverageStale:!online||coverageError||!coverage||now-Date.parse(coverage.generatedAt)>60000,
    progressError,coverageError,
    refresh};
}
