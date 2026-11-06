import {useCallback,useEffect,useState} from 'react';
import {z} from 'zod';
import {DiscoverySourcesSchema,OpportunitySourceSchema,type DiscoverySources,type OpportunitySource} from '@topomare/rockdev-contracts';
import {type RockdevPlaceV4} from './current-places.js';
import {discoveryJson,discoveryPost} from './detector-review-api.js';
import {placeProspect} from './place-artwork.js';

export function useDiscoverySources(online:boolean,active:boolean){
  const [value,setValue]=useState<DiscoverySources>(),[error,setError]=useState<string>(),[revision,setRevision]=useState(0);
  const refresh=useCallback(()=>setRevision(n=>n+1),[]);
  useEffect(()=>{if(!online||!active)return;const controller=new AbortController();let running=false;
    const load=async()=>{if(running)return;running=true;try{const next=DiscoverySourcesSchema.parse(await discoveryJson('/v1/rockdev/discovery/sources',{signal:controller.signal}));
      if(!controller.signal.aborted){setValue(next);setError(undefined);}}catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Sources unavailable.');}finally{running=false;}};
    void load();const timer=setInterval(()=>void load(),15000);return()=>{controller.abort();clearInterval(timer);};
  },[online,active,revision]);
  return {value,error,refresh};
}
export function useSavedOpportunitySources(places:readonly RockdevPlaceV4[],online:boolean,revision:number){
  const ids=places.filter(p=>p.kind==='SEARCH_AREA'&&placeProspect(p)?.origin==='CANDIDATE').map(p=>p.placeId).sort().join(',');
  const [sources,setSources]=useState<Record<string,OpportunitySource[]>>({});
  const [error,setError]=useState<string>();
  useEffect(()=>{if(!online||!ids)return;let active=true;
    void discoveryPost('/v1/rockdev/discovery/opportunity-sources',{placeIds:ids.split(',')}).then(raw=>{
      const result=z.object({sources:z.record(z.array(OpportunitySourceSchema))}).strict().parse(raw);
      if(active){setSources(result.sources);setError(undefined);}
    }).catch(e=>{if(active)setError(e instanceof Error?e.message:'Source information unavailable.');});return()=>{active=false;};
  },[ids,online,revision]);return {sources,error};
}
