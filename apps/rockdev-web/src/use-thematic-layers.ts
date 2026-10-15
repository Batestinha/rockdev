import {loadIcnfCatalog} from './coordinate-context-api.js';
import {useCallback,useEffect,useMemo,useState} from 'react';
import {OverlayLayerStateSchema,landOverlayDefinition,type OverlayLayer,type OverlayLayerState} from '@topomare/rockdev-contracts';
import {loadOverlayCatalog,loadScanningDatasetCatalog} from './overlay-api.js';
import {loadThematicFeatures,initialThematicStatuses,thematicTileZoom,type ThematicLoadResult} from './thematic-features.js';
import {updateThematicDisplay,visibleThematicFeatures} from './thematic-display.js';
import {osmTiles,type OsmViewport} from './osm-overlay-features.js';
import {availableMapOverlays} from './map-overlay-policy.js';
const storageKey='rockdev.thematic-layers.v1';
function saved(){try{return OverlayLayerStateSchema.array().max(200).parse(JSON.parse(localStorage.getItem(storageKey)??'[]'));}catch{return [];}}
export function useThematicLayers(online:boolean,active:boolean,viewport:OsmViewport|undefined,admin=false,picking=false){
  const [layers,setLayers]=useState<OverlayLayer[]>([]),[states,setStates]=useState<OverlayLayerState[]>(saved);
  const [scanPreviewIds,setScanPreviewIds]=useState<string[]>([]);
  useEffect(()=>{if(!picking)setScanPreviewIds(ids=>ids.length?[]:ids);},[picking]);
  const [scanningLayers,setScanningLayers]=useState<OverlayLayer[]>([]);
  const [display,setDisplay]=useState<ThematicLoadResult>({features:[],limited:false,statuses:{}}),[error,setError]=useState<string>();
  const [catalogError,setCatalogError]=useState<string>();
  const [catalogRevision,refresh]=useState(0);
  const [tileRevision,retryTiles]=useState(0);
  const [detailZoomRequest,setDetailZoomRequest]=useState<{zoom:number;revision:number}>();
  const [mode,setMode]=useState<'COMPOSITE'|'INDIVIDUAL'>(()=>{try{return localStorage.getItem('rockdev.icnf-mode.v1')==='INDIVIDUAL'?'INDIVIDUAL':'COMPOSITE';}catch{return 'COMPOSITE';}});
  useEffect(()=>{if(!online)return;const controller=new AbortController();
    const load=()=>void Promise.all([loadOverlayCatalog(controller.signal),loadIcnfCatalog(controller.signal)]).then(([value,composite])=>{
      value={...value,layers:availableMapOverlays([{...composite.layer,title:'ICNF'},...value.layers])};
      if(controller.signal.aborted)return;setCatalogError(undefined);setLayers(current=>JSON.stringify(current)===JSON.stringify(value.layers)?current:value.layers);
    }).catch(e=>{if(!controller.signal.aborted)setCatalogError(e instanceof Error?e.message:'Map layers unavailable');});
    load();const timer=setInterval(load,60000);return()=>{controller.abort();clearInterval(timer);};
  },[online,catalogRevision,admin]);
  // Private and legacy scanning inputs belong to the scanning picker. They are
  // never promoted to ordinary map overlays simply because the viewer is an admin.
  useEffect(()=>{if(!online||!admin){setScanningLayers([]);return;}const controller=new AbortController();
    void loadScanningDatasetCatalog(controller.signal).then(value=>{if(!controller.signal.aborted)setScanningLayers(value.layers);})
      .catch(()=>{if(!controller.signal.aborted)setScanningLayers([]);});return()=>controller.abort();
  },[online,admin,catalogRevision]);
  const preferences=useMemo(()=>layers.map(layer=>states.find(s=>s.id===layer.id)??{id:layer.id,visible:false,opacity:layer.key.startsWith('land.') ? .45 : .18}),[layers,states]);
  const effective=useMemo(()=>preferences.map(state=>{const key=layers.find(l=>l.id===state.id)?.key??'';
    return {...state,visible:state.visible&&(key==='icnf.composite'?mode==='COMPOSITE':key.startsWith('icnf.')?mode==='INDIVIDUAL':true)};
  }),[preferences,layers,mode]);
  const scanPreview=useMemo(()=>picking?availableMapOverlays(scanningLayers).filter(l=>!layers.some(p=>p.id===l.id)&&scanPreviewIds.includes(l.id)):[],[picking,scanningLayers,layers,scanPreviewIds]);
  const renderLayers=useMemo(()=>[...layers,...scanPreview],[layers,scanPreview]);
  const scanningStates=useMemo(()=>[...effective,...scanPreview.map(l=>({id:l.id,visible:true,opacity:.18}))],[effective,scanPreview]);
  const tileKey=viewport?osmTiles(viewport,16).map(tile=>`${tile.z}/${tile.x}/${tile.y}`).join(','):'';
  // Opacity is a display preference; changing it must not restart tile requests.
  const visibleIds=scanningStates.filter(state=>state.visible).map(state=>state.id).sort().join(',');
  const requestStates=useMemo(()=>visibleIds?visibleIds.split(',').map(id=>({id,visible:true,opacity:1})):[],[visibleIds]);
  const detailKey=viewport?Object.entries(initialThematicStatuses(renderLayers,scanningStates,viewport))
    .filter(([,status])=>status==='LOADING').map(([id])=>id).join(','):'';
  const features=useMemo(()=>online&&active&&viewport?visibleThematicFeatures(display.features,renderLayers,scanningStates,viewport):[],
    [online,active,display.features,renderLayers,scanningStates,detailKey]);
  const zoomIn=useCallback((id:string)=>{
    const definition=landOverlayDefinition(layers.find(l=>l.id===id)?.key??'');if(!definition||!viewport)return;
    // The tile budget may select a coarser level than the camera on a wide screen.
    const zoom=Math.min(18,viewport.zoom+Math.max(1,definition.minimumZoom-thematicTileZoom(viewport)+1));
    setDetailZoomRequest(current=>({zoom,revision:(current?.revision??0)+1}));
  },[layers,viewport]);
  const change=useCallback((state:OverlayLayerState)=>{const key=layers.find(l=>l.id===state.id)?.key??'';
    const land=landOverlayDefinition(key);
    if(state.visible&&!effective.find(s=>s.id===state.id)?.visible&&land&&viewport&&thematicTileZoom(viewport)<land.minimumZoom)zoomIn(state.id);
    if(state.visible&&key.startsWith('icnf.')){const nextMode=key==='icnf.composite'?'COMPOSITE':'INDIVIDUAL';setMode(nextMode);try{localStorage.setItem('rockdev.icnf-mode.v1',nextMode);}catch{}}
    setStates(current=>{
    const next=[...current.filter(s=>s.id!==state.id),state].slice(-200);
    try{localStorage.setItem(storageKey,JSON.stringify(next));}catch{/* in-memory preferences remain usable */}return next;
  });},[layers,effective,viewport,zoomIn]);
  useEffect(()=>{
    setError(undefined);if(!online||!active||!viewport){setDisplay({features:[],limited:false,statuses:{}});return;}
    setDisplay(previous=>updateThematicDisplay(previous,renderLayers,requestStates,viewport));
    const controller=new AbortController(),timer=setTimeout(()=>{
      const update=(result:Awaited<ReturnType<typeof loadThematicFeatures>>)=>{
        if(!controller.signal.aborted)setDisplay(previous=>updateThematicDisplay(previous,renderLayers,requestStates,viewport,result));
      };
      void loadThematicFeatures(renderLayers,requestStates,viewport,controller.signal,update).then(update)
        .catch(e=>{if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Map layer tiles unavailable');});
    },250);return()=>{clearTimeout(timer);controller.abort();};
  // Camera jitter inside the same tile coverage does not rebuild native scenes.
  },[online,active,tileKey,renderLayers,requestStates,tileRevision]);
  return {layers,scanningLayers,scanningStates,enableScanningLayer:(id:string)=>{
    if(layers.some(l=>l.id===id))change({id,visible:true,opacity:effective.find(s=>s.id===id)?.opacity??.18});
    else setScanPreviewIds(ids=>ids.includes(id)?ids:[...ids,id]);
  },states:effective,preferences,mode,features,statuses:display.statuses,error:catalogError??error,limited:display.limited,change,zoomIn,detailZoomRequest,
    retry:()=>retryTiles(v=>v+1),zoom:viewport?.zoom,refresh:()=>{refresh(v=>v+1);retryTiles(v=>v+1);}};
}
