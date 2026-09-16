import {useEffect,useState} from 'react';
import {DiscoveryProgressSchema,DiscoveryCoverageSchema,type DiscoveryProgress,type DiscoveryCoverage} from '@topomare/rockdev-contracts';
import {apiRequest} from '@topomare/rockdev-web-ui';

export function useDiscoveryProgress(online:boolean,active:boolean,viewport?:{west:number;south:number;east:number;north:number;zoom:number}) {
  const [progress,setProgress]=useState<DiscoveryProgress>(),[coverage,setCoverage]=useState<DiscoveryCoverage>();
  const [error,setError]=useState<string>(),[revision,setRevision]=useState(0),[now,setNow]=useState(Date.now());
  const [coverageQuery,setCoverageQuery]=useState<string>();
  const [visible,setVisible]=useState(document.visibilityState!=='hidden');
  useEffect(()=>{const update=()=>setVisible(document.visibilityState!=='hidden');document.addEventListener('visibilitychange',update);
    const clock=setInterval(()=>setNow(Date.now()),5000);return()=>{document.removeEventListener('visibilitychange',update);clearInterval(clock);};},[]);
  const query=viewport&&viewport.east>viewport.west&&viewport.north>viewport.south&&viewport.east-viewport.west<=30&&viewport.north-viewport.south<=30
    ?new URLSearchParams({west:String(viewport.west),south:String(viewport.south),east:String(viewport.east),north:String(viewport.north),zoom:String(viewport.zoom)}).toString():'';
  useEffect(()=>{
    if(!online||!active||!visible)return;
    const c=new AbortController();let timer:ReturnType<typeof setTimeout>;
    const load=async()=>{try{
      const outcomes=await Promise.allSettled([
        (async()=>{const r=await apiRequest('/v5/rockdev/detector/progress',{signal:c.signal});
          if(!r.ok)throw Error('Progress unavailable');const next=DiscoveryProgressSchema.parse(await r.json());
          if(!c.signal.aborted)setProgress(next);})(),
        (async()=>{if(!query){setCoverage(undefined);setCoverageQuery(query);return;}
          const r=await apiRequest(`/v5/rockdev/detector/coverage?${query}`,{signal:c.signal});
          if(!r.ok)throw Error('Coverage unavailable');const next=DiscoveryCoverageSchema.parse(await r.json());
          if(!c.signal.aborted){setCoverage(next);setCoverageQuery(query);}})(),
      ]);
      if(c.signal.aborted)return;
      setError(outcomes.some(r=>r.status==='rejected')?'Some discovery information could not be refreshed. Last received information is retained.':undefined);
      setNow(Date.now());
    }catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Discovery progress unavailable');}
    finally{if(!c.signal.aborted)timer=setTimeout(()=>void load(),15000);}};
    timer=setTimeout(()=>void load(),180);return()=>{c.abort();clearTimeout(timer);};
  },[online,active,visible,query,revision]);
  // Retain the rendered survey while the next viewport is loading. Clearing it
  // on every move sends an empty GeoJSON source to the map and causes a flash.
  return {progress,coverage,coverageUpdating:coverageQuery!==query,error,stale:!online||!progress||now-Date.parse(progress.generatedAt)>60000||
    !!(coverageQuery===query&&coverage&&now-Date.parse(coverage.generatedAt)>60000),
    refresh:()=>setRevision(n=>n+1)};
}
