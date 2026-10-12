import {loadIcnfCatalog} from './coordinate-context-api.js';
import {useCallback,useEffect,useMemo,useState} from 'react';
import {OverlayLayerStateSchema,type OverlayLayer,type OverlayLayerState} from '@topomare/rockdev-contracts';
import {loadOverlayCatalog,loadScanningDatasetCatalog} from './overlay-api.js';
import {loadThematicFeatures,type ThematicFeature} from './thematic-features.js';
import {osmTiles,type OsmViewport} from './osm-overlay-features.js';
const storageKey='rockdev.thematic-layers.v1';
function saved(){try{return OverlayLayerStateSchema.array().max(200).parse(JSON.parse(localStorage.getItem(storageKey)??'[]'));}catch{return [];}}
export function useThematicLayers(online:boolean,active:boolean,viewport:OsmViewport|undefined,admin=false){
  const [layers,setLayers]=useState<OverlayLayer[]>([]),[states,setStates]=useState<OverlayLayerState[]>(saved);
  const [features,setFeatures]=useState<ThematicFeature[]>([]),[error,setError]=useState<string>(),[limited,setLimited]=useState(false);
  const [catalogError,setCatalogError]=useState<string>();
  const [catalogRevision,refresh]=useState(0);
  const [mode,setMode]=useState<'COMPOSITE'|'INDIVIDUAL'>(()=>{try{return localStorage.getItem('rockdev.icnf-mode.v1')==='INDIVIDUAL'?'INDIVIDUAL':'COMPOSITE';}catch{return 'COMPOSITE';}});
  useEffect(()=>{if(!online)return;const controller=new AbortController();
    const load=()=>void Promise.all([(admin?loadScanningDatasetCatalog:loadOverlayCatalog)(controller.signal),loadIcnfCatalog(controller.signal)]).then(([value,composite])=>{
      value={...value,layers:[{...composite.layer,title:`ICNF (${composite.sources.length}/${composite.expectedSources})`},...value.layers]};
      if(controller.signal.aborted)return;setCatalogError(undefined);setLayers(current=>JSON.stringify(current)===JSON.stringify(value.layers)?current:value.layers);
    }).catch(e=>{if(!controller.signal.aborted)setCatalogError(e instanceof Error?e.message:'Map layers unavailable');});
    load();const timer=setInterval(load,60000);return()=>{controller.abort();clearInterval(timer);};
  },[online,catalogRevision,admin]);
  const preferences=useMemo(()=>layers.map(layer=>states.find(s=>s.id===layer.id)??{id:layer.id,visible:false,opacity:.18}),[layers,states]);
  const effective=useMemo(()=>preferences.map(state=>{const key=layers.find(l=>l.id===state.id)?.key??'';
    return {...state,visible:state.visible&&(key==='icnf.composite'?mode==='COMPOSITE':key.startsWith('icnf.')?mode==='INDIVIDUAL':true)};
  }),[preferences,layers,mode]);
  const tileKey=viewport?osmTiles(viewport,16).map(tile=>`${tile.z}/${tile.x}/${tile.y}`).join(','):'';
  const change=useCallback((state:OverlayLayerState)=>{const key=layers.find(l=>l.id===state.id)?.key??'';
    if(state.visible&&key.startsWith('icnf.')){const nextMode=key==='icnf.composite'?'COMPOSITE':'INDIVIDUAL';setMode(nextMode);try{localStorage.setItem('rockdev.icnf-mode.v1',nextMode);}catch{}}
    setStates(current=>{
    const next=[...current.filter(s=>s.id!==state.id),state].slice(-200);
    try{localStorage.setItem(storageKey,JSON.stringify(next));}catch{/* in-memory preferences remain usable */}return next;
  });},[layers]);
  useEffect(()=>{
    setFeatures([]);setLimited(false);if(!online||!active||!viewport)return;
    const controller=new AbortController(),timer=setTimeout(()=>{
      setError(undefined);void loadThematicFeatures(layers,effective,viewport,controller.signal).then(result=>{
        if(!controller.signal.aborted){setFeatures(result.features);setLimited(result.limited);}
      }).catch(e=>{if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Map layer tiles unavailable');});
    },250);return()=>{clearTimeout(timer);controller.abort();};
  // Camera jitter inside the same tile coverage does not rebuild native scenes.
  },[online,active,tileKey,layers,effective]);
  return {layers,states:effective,preferences,mode,features,error:catalogError??error,limited,change,refresh:()=>refresh(v=>v+1)};
}
