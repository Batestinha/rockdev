import {FROZEN_MAP_CHANGED,frozenMapLayers,inspectFrozenLayer} from "./offline-map-layers.js";
import {ROCK_TYPE_LEAVES} from '@topomare/rockdev-contracts';
import {workspaceRasterLayers,defaultRasterState} from './workspace-map-layers.js';
import {readUnderlays,UNDERLAY_STORAGE_KEYS,NORMAL_UNDERLAY_IDS} from './map-presentation.js';
import {startTransition,useEffect,useMemo,useRef,useState} from 'react';
import {MapLayerCatalogSchema,MapLayerStateSchema,MapLayerInspectionSchema,
  type MapLayerCatalog,type MapLayerState,type MapLayerInspection,type RockdevMapCatalog} from '@topomare/rockdev-contracts';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {useRockTypeSelection} from './use-rock-type-selection.js';
import {shareMapLayerIdentity} from './map-layer-identity.js';
import {discardResponseBody} from './http-response.js';
import {browserLocalStorage} from './browser-storage.js';
function savedLayers(threeD=false):MapLayerState[]{return readUnderlays(browserLocalStorage(),threeD);}
export async function inspectMapLayer(id:string,revision:string,coordinates:[number,number][],sourceSha256?:string,signal?:AbortSignal) {
  const q=sourceSha256?'?sourceSha256='+sourceSha256:'';
  const response=await apiRequest(`/v4/rockdev/map-layers/${id}/${revision}/inspect${q}`,{method:'POST',
    headers:{'content-type':'application/json'},body:JSON.stringify({coordinates}),...(signal?{signal}:{})});
  if(!response.ok){await discardResponseBody(response);throw Error(`Layer inspection unavailable (${response.status})`);}
  return MapLayerInspectionSchema.parse(await response.json());
}
export function useMapLayers(online:boolean,viewport:{west:number;south:number;east:number;north:number}|undefined,sourceSha256?:string,mapCatalog?:RockdevMapCatalog) {
  const [catalog,setCatalog]=useState<MapLayerCatalog>(),[states,setStates]=useState(()=>savedLayers());
  const [threeDStates,setThreeDStates]=useState(()=>savedLayers(true));
  const [frozenRevision,setFrozenRevision]=useState(0);
  const [error,setError]=useState<string>();
  const rockTypes=useRockTypeSelection();
  // The published layer catalog supplies the local imagery revision. Do not
  // request the national mosaic first and then request the same viewport again
  // when that revision arrives. The independent vector basemap stays immediate.
  const imageryCatalog=!online||catalog||error?mapCatalog:undefined;
  const layers=useMemo(()=>workspaceRasterLayers(catalog?.layers??[],imageryCatalog,sourceSha256)
    .filter(layer=>layer.id!=='lneg-rock-types')
    // Unset while every toggle is on: that is the complete geological map.
    .map(layer=>layer.id==='lneg-geological-sheets'&&rockTypes.selection.length<ROCK_TYPE_LEAVES.length?{...layer,visibleRockTypes:rockTypes.selection}:layer),
    [catalog?.layers,imageryCatalog,sourceSha256,online,frozenRevision,rockTypes.selection]);
  useEffect(()=>{startTransition(()=>setStates(current=>{
    const fresh=layers.filter(l=>!current.some(s=>s.id===l.id));
    return fresh.length?[...current,...fresh.map(layer=>({...defaultRasterState(layer),visible:layer.id==='discovery-imagery'}))]:current;
  }));},[layers]);
  useEffect(()=>{startTransition(()=>setThreeDStates(current=>{
    // Native photogrammetry is the 3D basemap. Draping orthophotos over it
    // stretches top-down pixels over facades; every overlay is an explicit,
    // separately saved 3D choice, never inherited from 2D basemap visibility.
    const fresh=layers.filter(layer=>!current.some(state=>state.id===layer.id));
    return fresh.length?[...current,...fresh.map(layer=>({...defaultRasterState(layer,true),visible:layer.id==='discovery-imagery'}))]:current;
  }));},[layers]);
  const [inspection,setInspection]=useState<MapLayerInspection>();
  const [inspecting,setInspecting]=useState(false),[inspectLayer,setInspectLayer]=useState<string>();
  const pending=useRef<AbortController|undefined>(undefined);
  const west=Math.max(-32,viewport?.west??0),east=Math.min(-6,viewport?.east??0),south=Math.max(30,viewport?.south??0),north=Math.min(43,viewport?.north??0);
  const query=east>west&&north>south?new URLSearchParams({west:String(west),east:String(east),south:String(south),north:String(north),...(sourceSha256?{sourceSha256}:{})}).toString():'';
  useEffect(()=>{const mounted=()=>{if(online)return;pending.current?.abort();const pack=frozenMapLayers();setCatalog(pack?.catalog);setFrozenRevision(revision=>revision+1);setInspection(undefined);setInspecting(false);setError(undefined);
};
    mounted();window.addEventListener(FROZEN_MAP_CHANGED,mounted);return()=>window.removeEventListener(FROZEN_MAP_CHANGED,mounted);},[online]);
  useEffect(()=>{if(!online||!query)return;const c=new AbortController();let timer:ReturnType<typeof setTimeout>;
    const load=async()=>{try{const r=await apiRequest('/v4/rockdev/map-layers?'+query,{signal:c.signal});if(!r.ok){await discardResponseBody(r);throw Error(`Map layers unavailable (${r.status})`);}
      const next=MapLayerCatalogSchema.parse(await r.json());if(c.signal.aborted)return;
      // A transitioned camera publication does not make later network results
      // interruptible automatically. Keep background data off the input lane.
      startTransition(()=>{setCatalog(current=>shareMapLayerIdentity(current,next));setError(undefined);});

    }catch(e){if(!c.signal.aborted)startTransition(()=>setError(e instanceof Error?e.message:'Map layers unavailable'));}
    finally{if(!c.signal.aborted)timer=setTimeout(()=>void load(),30000);}};
    timer=setTimeout(()=>void load(),150);return()=>{c.abort();clearTimeout(timer);};},[online,query]);
  useEffect(()=>{try{localStorage.setItem(UNDERLAY_STORAGE_KEYS.twoD,JSON.stringify(states.filter(s=>(NORMAL_UNDERLAY_IDS as readonly string[]).includes(s.id))));}catch{/* Private storage may be disabled. */}},[states]);
  useEffect(()=>{try{localStorage.setItem(UNDERLAY_STORAGE_KEYS.threeD,JSON.stringify(threeDStates.filter(s=>(NORMAL_UNDERLAY_IDS as readonly string[]).includes(s.id))));}catch{/* Private storage may be disabled. */}},[threeDStates]);
  useEffect(()=>()=>pending.current?.abort(),[]);
  useEffect(()=>{pending.current?.abort();setInspection(undefined);setInspecting(false);},[inspectLayer,sourceSha256,online]);
  const inspect=async(coordinate:[number,number])=>{const layer=layers.find(l=>l.id===inspectLayer);if(!layer)return;
    pending.current?.abort();const c=new AbortController();pending.current=c;setInspecting(true);setInspection(undefined);
    try{const result=online?await inspectMapLayer(layer.id,layer.revision,[coordinate],sourceSha256,c.signal):await inspectFrozenLayer(layer.id,[coordinate]);if(!c.signal.aborted){setInspection(result);setError(undefined);}}
    catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Layer inspection unavailable');}
    finally{if(!c.signal.aborted)setInspecting(false);}};
  return {catalog,layers,states,setStates,threeDStates,setThreeDStates,error,inspection,inspecting,inspectLayer,setInspectLayer,inspect,rockTypes};
}
