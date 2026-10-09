import {startTransition,useEffect,useRef,useState} from 'react';
import type {RockdevPlaceV4} from '@topomare/rockdev-contracts';
import {loadMapChildrenPage,loadPlaceDetail} from './place-api.js';
import {clipRockdevNationalViewport,type MapViewport} from './map-view-policy.js';

const MAXIMUM_CONTEXT_PLACES=5000;
type Context={key:string;places:RockdevPlaceV4[];loading:boolean;error?:string|undefined;truncated:boolean};
/** Navigation cohorts are not derived from the currently displayed zoom tier.
 * Fetch immediate children only; keep the payload bounded and report truncation. */
export function useMapHierarchy({selectedId,selected,ancestorIds,knownPlaces,offlinePlaces,online,viewport,includeArchived,revision}:{
  selectedId:string|undefined;selected:RockdevPlaceV4|undefined;ancestorIds:readonly string[];
  knownPlaces:readonly RockdevPlaceV4[];offlinePlaces:readonly RockdevPlaceV4[];online:boolean;
  viewport:MapViewport|undefined;includeArchived:boolean;revision:number;
}){
  const [context,setContext]=useState<Context>({key:'',places:[],loading:false,truncated:false});
  const latest=useRef({selected,knownPlaces,offlinePlaces,ancestorIds});latest.current={selected,knownPlaces,offlinePlaces,ancestorIds};
  const parentKey=ancestorIds.join(':'),bounds=viewport&&clipRockdevNationalViewport(viewport);
  const selectionKey=JSON.stringify([selectedId,parentKey,includeArchived,online]);
  const boundsKey=bounds?[bounds.west,bounds.south,bounds.east,bounds.north].map(n=>Number(n.toFixed(5))).join(','):'';
  useEffect(()=>{
    if(!selectedId){setContext({key:selectionKey,places:[],loading:false,truncated:false});return;}
    if(!latest.current.selected||latest.current.selected.placeId!==selectedId)return;
    if(!online){setContext({key:selectionKey,places:[...latest.current.offlinePlaces],loading:false,truncated:false});return;}
    const abort=new AbortController();
    startTransition(()=>setContext(current=>({...(current.key===selectionKey?current:{key:selectionKey,places:[],truncated:false}),loading:true,error:undefined})));
    void (async()=>{
      const current=latest.current,byId=new Map(current.knownPlaces.map(place=>[place.placeId,place]));
      byId.set(current.selected!.placeId,current.selected!);
      // Detail provides an authenticated ancestor identity chain. Load only
      // missing geometry; never infer permission from a saved context record.
      const ancestors=await Promise.all(current.ancestorIds.map(async id=>byId.get(id)??(await loadPlaceDetail(id,abort.signal)).place));
      for(const place of ancestors)byId.set(place.placeId,place);
      const containers=[...ancestors,...(current.selected!.kind==='BOULDER'?[]:[current.selected!])];
      const parents=[undefined,...new Set(containers.map(place=>place.placeId))];
      const next=new Map<string,RockdevPlaceV4>([...ancestors,current.selected!].map(place=>[place.placeId,place]));
      const values=boundsKey.split(',').map(Number),box=boundsKey?{west:values[0]!,south:values[1]!,east:values[2]!,north:values[3]!}:{};
      let index=0,truncated=false;
      const worker=async()=>{while(index<parents.length&&!abort.signal.aborted){
        const parentPlaceId=parents[index++];let cursor:string|undefined;const seen=new Set<string>();
        do{
          if(next.size>=MAXIMUM_CONTEXT_PLACES){truncated=true;break;}
          const page=await loadMapChildrenPage({parentPlaceId,includeArchived,limit:200,...box,...(cursor?{cursor}:{})},abort.signal);
          if(abort.signal.aborted)return;
          for(const place of page.places){if(next.size>=MAXIMUM_CONTEXT_PLACES&&!next.has(place.placeId)){truncated=true;break;}next.set(place.placeId,place);}
          cursor=page.nextCursor??undefined;
          if(cursor&&seen.has(cursor))throw Error('Map hierarchy pagination did not advance');
          if(cursor)seen.add(cursor);
        }while(cursor&&!abort.signal.aborted);
      }};
      await Promise.all([worker(),worker()]);
      if(!abort.signal.aborted)startTransition(()=>setContext({key:selectionKey,places:[...next.values()],loading:false,truncated,
        ...(truncated?{error:'Map context is partial. Zoom in to load the remaining containers.'}:{})}));
    })().catch(error=>{if(!abort.signal.aborted){
      // Cancel the other pagination worker as well; a failed context cannot
      // continue fetching in the background after publishing its error.
      abort.abort();startTransition(()=>setContext(current=>({...current,
      ...([401,403,404].includes((error as {status?:number}).status??0)?{places:[],truncated:false}:{}),loading:false,
      error:error instanceof Error?error.message:'Map hierarchy is unavailable'})));}});
    return()=>abort.abort();
  },[selectedId,selected?.placeId,selected?.geometryRevision,parentKey,boundsKey,includeArchived,online,revision,offlinePlaces,selectionKey]);
  // Do not render a previous branch while the new selection detail is loading.
  return context.key===selectionKey?context:{key:selectionKey,places:[],loading:!!selectedId,truncated:false,error:undefined};
}
