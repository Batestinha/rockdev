import {FROZEN_MAP_CHANGED,frozenMapLayers,inspectFrozenLayer} from "./offline-map-layers.js";
import {workspaceRasterLayers,WORKSPACE_RASTER_IDS,defaultRasterState,adjacentGeologyStates} from './workspace-map-layers.js';
import {startTransition,useEffect,useMemo,useRef,useState} from 'react';
import {MapLayerCatalogSchema,MapLayerStateSchema,MapLayerInspectionSchema,
  type MapLayerCatalog,type MapLayerState,type MapLayerInspection,type RockdevMapCatalog} from '@topomare/rockdev-contracts';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {encodeRockTypeSelection} from '@topomare/rockdev-contracts';
import {offlineRockTypeRegion,offlineRockTypeGeneration} from './offline-geology.js';
import {inspectRockTypes} from './rock-type-protocol.js';
import {useRockTypeSelection} from './use-rock-type-selection.js';
import {shareMapLayerIdentity} from './map-layer-identity.js';
const storageKey='rockdev-map-layers-v2';
const threeDStorageKey='rockdev-map-layers-3d-v1';
function savedLayers(threeD=false):MapLayerState[]{try{
  const current=localStorage.getItem(threeD?threeDStorageKey:storageKey);
  const saved=MapLayerStateSchema.array().max(16).parse(JSON.parse(current??(!threeD?localStorage.getItem('rockdev-map-layers-v1'):null)??'[]')).filter(s=>WORKSPACE_RASTER_IDS.has(s.id));
  return current===null?adjacentGeologyStates(saved):saved;
}catch{return [];}}
export async function inspectMapLayer(id:string,revision:string,coordinates:[number,number][],sourceSha256?:string,signal?:AbortSignal) {
  const q=sourceSha256?'?sourceSha256='+sourceSha256:'';
  const response=await apiRequest(`/v4/rockdev/map-layers/${id}/${revision}/inspect${q}`,{method:'POST',
    headers:{'content-type':'application/json'},body:JSON.stringify({coordinates}),...(signal?{signal}:{})});
  if(!response.ok)throw Error(`Layer inspection unavailable (${response.status})`);
  return MapLayerInspectionSchema.parse(await response.json());
}
export function useMapLayers(online:boolean,viewport:{west:number;south:number;east:number;north:number}|undefined,sourceSha256?:string,mapCatalog?:RockdevMapCatalog) {
  const [catalog,setCatalog]=useState<MapLayerCatalog>(),[states,setStates]=useState(()=>savedLayers());
  const [threeDStates,setThreeDStates]=useState(()=>savedLayers(true));
  const [frozenRevision,setFrozenRevision]=useState(0);
  const rockTypes=useRockTypeSelection(),selectionKey=encodeRockTypeSelection(rockTypes.selection);
  const layers=useMemo(()=>{
    // Live geology is independent of optional offline capture and sync tools.
    const next=workspaceRasterLayers(catalog?.layers??[],mapCatalog,sourceSha256),region=online?undefined:offlineRockTypeRegion();
    if(!online&&!next.some(layer=>layer.id==='lneg-rock-types'))next.unshift({id:'lneg-rock-types',title:'Rock types',kind:'GEOLOGY',modality:null,
      revision:'1',availability:region?'READY':'UNAVAILABLE',minimumZoom:8,maximumZoom:15,tiles:'',legend:[],sources:[],sourcesTruncated:false,cells:[],footprint:null,offlineAllowed:true,delivery:'IMMUTABLE',
      provider:{title:'LNEG mapped lithology',attribution:'© LNEG · CC BY 4.0',url:'https://ogcapi.lneg.pt/collections',note:region?'Frozen mapped units in this saved area. Zoom does not increase source accuracy.':'Open a v7 saved area to filter its frozen rock types.'}});
    return next.map(layer=>layer.id==='lneg-rock-types'?{...layer,availability:online?layer.availability:region?'READY' as const:'UNAVAILABLE' as const,
      delivery:'IMMUTABLE' as const,
      tiles:`rocktypes://${online?'live':'offline'}/${selectionKey}/{z}/{x}/{y}${online?`?revision=${layer.revision}`:`?snapshot=${offlineRockTypeGeneration()}`}`}:layer);
  },[catalog?.layers,mapCatalog,sourceSha256,online,selectionKey,frozenRevision]);
  useEffect(()=>{startTransition(()=>setStates(current=>{
    const fresh=layers.filter(l=>!current.some(s=>s.id===l.id)),local=(id:string)=>id==='ortofotos';
    const next=[...fresh.filter(l=>!local(l.id)).map(layer=>defaultRasterState(layer)),...current.filter(s=>WORKSPACE_RASTER_IDS.has(s.id)),...fresh.filter(l=>local(l.id)).map(layer=>defaultRasterState(layer))];
    const ordered=fresh.some(layer=>layer.id==='lneg-rock-types'||layer.id==='lneg-geological-sheets')?adjacentGeologyStates(next):next;
    return ordered.length===current.length&&ordered.every((state,index)=>state===current[index])?current:ordered;
  }));},[layers]);
  useEffect(()=>{startTransition(()=>setThreeDStates(current=>{
    // Native photogrammetry is the 3D basemap. Draping orthophotos over it
    // stretches top-down pixels over facades; every overlay is an explicit,
    // separately saved 3D choice, never inherited from 2D basemap visibility.
    const fresh=layers.filter(layer=>!current.some(state=>state.id===layer.id));
    return fresh.length?[...current,...fresh.map(layer=>defaultRasterState(layer,true))]:current;
  }));},[layers]);
  const [error,setError]=useState<string>(),[inspection,setInspection]=useState<MapLayerInspection>();
  const [inspecting,setInspecting]=useState(false),[inspectLayer,setInspectLayer]=useState<string>();
  const pending=useRef<AbortController|undefined>(undefined);
  const west=Math.max(-32,viewport?.west??0),east=Math.min(-6,viewport?.east??0),south=Math.max(30,viewport?.south??0),north=Math.min(43,viewport?.north??0);
  const query=east>west&&north>south?new URLSearchParams({west:String(west),east:String(east),south:String(south),north:String(north),...(sourceSha256?{sourceSha256}:{})}).toString():'';
  useEffect(()=>{const mounted=()=>{if(online)return;pending.current?.abort();const pack=frozenMapLayers();setCatalog(pack?.catalog);setFrozenRevision(revision=>revision+1);setInspection(undefined);setInspecting(false);setError(undefined);
};
    mounted();window.addEventListener(FROZEN_MAP_CHANGED,mounted);return()=>window.removeEventListener(FROZEN_MAP_CHANGED,mounted);},[online]);
  useEffect(()=>{if(!online||!query)return;const c=new AbortController();let timer:ReturnType<typeof setTimeout>;
    const load=async()=>{try{const r=await apiRequest('/v4/rockdev/map-layers?'+query,{signal:c.signal});if(!r.ok)throw Error(`Map layers unavailable (${r.status})`);
      const next=MapLayerCatalogSchema.parse(await r.json());if(c.signal.aborted)return;
      // A transitioned camera publication does not make later network results
      // interruptible automatically. Keep background data off the input lane.
      startTransition(()=>{setCatalog(current=>shareMapLayerIdentity(current,next));setError(undefined);});

    }catch(e){if(!c.signal.aborted)startTransition(()=>setError(e instanceof Error?e.message:'Map layers unavailable'));}
    finally{if(!c.signal.aborted)timer=setTimeout(()=>void load(),30000);}};
    timer=setTimeout(()=>void load(),150);return()=>{c.abort();clearTimeout(timer);};},[online,query]);
  useEffect(()=>{try{localStorage.setItem(storageKey,JSON.stringify(states));}catch{/* Private storage may be disabled. */}},[states]);
  useEffect(()=>{try{localStorage.setItem(threeDStorageKey,JSON.stringify(threeDStates));}catch{/* Private storage may be disabled. */}},[threeDStates]);
  useEffect(()=>()=>pending.current?.abort(),[]);
  useEffect(()=>{pending.current?.abort();setInspection(undefined);setInspecting(false);},[inspectLayer,sourceSha256,online]);
  const inspect=async(coordinate:[number,number])=>{const layer=layers.find(l=>l.id===inspectLayer);if(!layer)return;
    pending.current?.abort();const c=new AbortController();pending.current=c;setInspecting(true);setInspection(undefined);
    try{const result=online?layer.id==='lneg-rock-types'?await inspectRockTypes(coordinate,layer.revision):await inspectMapLayer(layer.id,layer.revision,[coordinate],sourceSha256,c.signal):await inspectFrozenLayer(layer.id,[coordinate]);if(!c.signal.aborted){setInspection(result);setError(undefined);}}
    catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Layer inspection unavailable');}
    finally{if(!c.signal.aborted)setInspecting(false);}};
  return {catalog,layers,states,setStates,threeDStates,setThreeDStates,error,inspection,inspecting,inspectLayer,setInspectLayer,inspect,rockTypes};
}
