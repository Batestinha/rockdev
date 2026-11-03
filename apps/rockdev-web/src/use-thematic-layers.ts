import type {NativeThematicLayer,NativeThematicReport} from './native-thematic-layers.js';
import {offlineRockLayer,loadOfflineRockVectors} from './offline-rock-vectors.js';
import {offlineRockTypeGeneration} from './offline-geology.js';
import {useCallback,useEffect,useMemo,useState} from 'react';
import {DEFAULT_ROCK_TYPE_SELECTION,type OverlayLayerV2,type OverlayLayer,type OverlayLayerState} from '@topomare/rockdev-contracts';
import {loadOverlayCatalog,loadScanningDatasetCatalog} from './overlay-api.js';
import {loadThematicFeatures,initialThematicStatuses,type ThematicLoadResult} from './thematic-features.js';
import {updateThematicDisplay,visibleThematicFeatures} from './thematic-display.js';
import {osmTiles,type OsmViewport} from './osm-overlay-features.js';
import {availableMapOverlays} from './map-overlay-policy.js';
import {browserLocalStorage} from './browser-storage.js';
import {ICNF_DATASETS_KEY,icnfDatasetKeys,readIcnfDatasets,thematicControlShown,thematicLayerShown,withIcnfDatasets,THEMATIC_STORAGE_KEY as storageKey,THEMATIC_FILTER_KEY,readThematicStates,readCategoryFilters,filterThematicFeatures,selectedCategories,thematicStack} from './thematic-preferences.js';
export function useThematicLayers(online:boolean,active:boolean,viewport:OsmViewport|undefined,admin=false,picking=false,options?:{threeD?:boolean;rockTypes:{selection:readonly string[];setSelection:(value:string[])=>void}}){
  const [onlineLayers,setLayers]=useState<OverlayLayerV2[]>([]),[states,setStates]=useState<OverlayLayerState[]>(()=>readThematicStates(browserLocalStorage(),options?.threeD));
  const offlineGeneration=offlineRockTypeGeneration();
  const layers=useMemo(()=>online?onlineLayers:[offlineRockLayer()].filter((l):l is OverlayLayerV2=>!!l),[online,onlineLayers,offlineGeneration]);
  const [categoryFilters,setCategoryFilters]=useState(()=>readCategoryFilters(browserLocalStorage()));
  const rockTypes=options?.rockTypes??{selection:DEFAULT_ROCK_TYPE_SELECTION,setSelection:(_value:string[])=>{}};
  const [scanPreviewIds,setScanPreviewIds]=useState<string[]>([]);
  useEffect(()=>{if(!picking)setScanPreviewIds(ids=>ids.length?[]:ids);},[picking]);
  const [scanningLayers,setScanningLayers]=useState<OverlayLayer[]>([]);
  const [display,setDisplay]=useState<ThematicLoadResult>({features:[],limited:false,statuses:{}}),[error,setError]=useState<string>();
  const [nativeReport,setNativeReport]=useState<NativeThematicReport>({statuses:{},categories:{},filteredEmpty:{}});
  const reportNative=useCallback((report:NativeThematicReport)=>setNativeReport(report),[]);
  const [catalogError,setCatalogError]=useState<string>();
  const [catalogRevision,refresh]=useState(0);
  const [tileRevision,retryTiles]=useState(0);
  const [chosenDatasets,setChosenDatasets]=useState<string[]|undefined>(()=>readIcnfDatasets(browserLocalStorage()));
  useEffect(()=>{if(!online)return;const controller=new AbortController();
    const load=()=>void loadOverlayCatalog(controller.signal).then(value=>{
      value={...value,layers:availableMapOverlays(value.layers).sort((a,b)=>thematicStack(a.key)-thematicStack(b.key))};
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
  const preferences=useMemo(()=>layers.map(layer=>states.find(s=>s.id===layer.id)??{id:layer.id,visible:false,opacity:layer.key==='geology.rock-types'?.65:layer.key.startsWith('land.') ? .45 : .18}),[layers,states]);
  const datasetKeys=useMemo(()=>icnfDatasetKeys(layers),[layers]);
  const selectedDatasets=useMemo(()=>chosenDatasets?chosenDatasets.filter(key=>datasetKeys.includes(key)):datasetKeys,[chosenDatasets,datasetKeys]);
  const icnfDatasets=useMemo(()=>({selected:selectedDatasets,set:(keys:string[])=>{setChosenDatasets(keys);
    try{localStorage.setItem(ICNF_DATASETS_KEY,JSON.stringify(keys));}catch{/* in-memory preferences remain usable */}}}),[selectedDatasets]);
  const effective=useMemo(()=>preferences.map(state=>{const key=layers.find(l=>l.id===state.id)?.key??'';
    // Picking scan objects still selects from the rock-type layer itself.
    return {...state,visible:state.visible&&(picking&&key==='geology.rock-types'||thematicLayerShown(key,online,selectedDatasets.length))};
  }),[preferences,layers,online,selectedDatasets.length,picking]);
  const panelStates=useMemo(()=>preferences.map(state=>({...state,visible:state.visible&&thematicControlShown(layers.find(l=>l.id===state.id)?.key??'',online)})),[preferences,layers,online]);
  // Everything downstream draws the ICNF overlay from these tiles, in 2D and 3D alike.
  const drawnLayers=useMemo(()=>withIcnfDatasets(layers,selectedDatasets,datasetKeys.length),[layers,selectedDatasets,datasetKeys.length]);
  const scanPreview=useMemo(()=>picking?availableMapOverlays(scanningLayers).filter(l=>!layers.some(p=>p.id===l.id)&&scanPreviewIds.includes(l.id)):[],[picking,scanningLayers,layers,scanPreviewIds]);
  const renderLayers=useMemo(()=>[...drawnLayers,...scanPreview],[drawnLayers,scanPreview]);
  const scanningStates=useMemo(()=>[...effective,...scanPreview.map(l=>({id:l.id,visible:true,opacity:.18}))],[effective,scanPreview]);
  const native=online&&active&&!options?.threeD;
  const nativeLayers=useMemo<NativeThematicLayer[]>(()=>native?drawnLayers.filter(layer=>layer.tiles?.startsWith('/v2/rockdev/overlays/')&&effective.some(s=>s.id===layer.id&&s.visible))
    .map(layer=>({layer,state:effective.find(s=>s.id===layer.id)!,categories:selectedCategories(layer,categoryFilters),rockTypes:rockTypes.selection})):[],
    [native,drawnLayers,effective,categoryFilters,rockTypes.selection]);
  const decodedLayers=useMemo(()=>native?renderLayers.filter(layer=>!layer.tiles?.startsWith('/v2/rockdev/overlays/')):renderLayers,[native,renderLayers]);
  const tileKey=viewport?osmTiles(viewport,18).map(tile=>`${tile.z}/${tile.x}/${tile.y}`).join(','):'';
  // Opacity is a display preference; changing it must not restart tile requests.
  const visibleIds=scanningStates.filter(state=>state.visible).map(state=>state.id).sort().join(',');
  const requestStates=useMemo(()=>visibleIds?visibleIds.split(',').map(id=>({id,visible:true,opacity:1})):[],[visibleIds]);
  const detailKey=viewport?Object.entries(initialThematicStatuses(renderLayers,scanningStates,viewport))
    .filter(([,status])=>status==='LOADING').map(([id])=>id).join(','):'';
  const visibleFeatures=useMemo(()=>active&&viewport?visibleThematicFeatures(display.features,decodedLayers,scanningStates,viewport):[],
    [online,active,display.features,decodedLayers,scanningStates,detailKey]);
  const features=useMemo(()=>filterThematicFeatures(visibleFeatures,renderLayers,categoryFilters,rockTypes.selection),
    [visibleFeatures,renderLayers,categoryFilters,rockTypes.selection]);
  const filteredEmpty={...Object.fromEntries(renderLayers.map(l=>[l.id,visibleFeatures.some(f=>f.layerId===l.id)&&!features.some(f=>f.layerId===l.id)])),...(native?nativeReport.filteredEmpty:{})};
  const change=useCallback((state:OverlayLayerState)=>{
    setStates(current=>{
    const next=[...current.filter(s=>s.id!==state.id),state].slice(-200);
    try{localStorage.setItem(storageKey,JSON.stringify(next));}catch{/* in-memory preferences remain usable */}return next;
  });},[]);
  useEffect(()=>{
    setError(undefined);if(!active||!viewport){setDisplay({features:[],limited:false,statuses:{}});return;}
    setDisplay(previous=>updateThematicDisplay(previous,decodedLayers,requestStates,viewport));
    const controller=new AbortController(),timer=setTimeout(()=>{
      const update=(result:Awaited<ReturnType<typeof loadThematicFeatures>>)=>{
        if(!controller.signal.aborted)setDisplay(previous=>updateThematicDisplay(previous,decodedLayers,requestStates,viewport,result));
      };
      void (online?loadThematicFeatures(decodedLayers,requestStates,viewport,controller.signal,update):
        requestStates.some(s=>s.visible&&s.id===offlineRockLayer()?.id)?loadOfflineRockVectors(viewport,controller.signal).then(features=>({features,limited:false,statuses:Object.fromEntries(layers.map(l=>[l.id,features.length?'READY' as const:'EMPTY' as const]))})):Promise.resolve({features:[],limited:false,statuses:{}})).then(update)
        .catch(e=>{if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Map layer tiles unavailable');});
    },250);return()=>{clearTimeout(timer);controller.abort();};
  // Camera jitter inside the same tile coverage does not rebuild native scenes.
  },[online,active,tileKey,decodedLayers,requestStates,tileRevision]);
  return {layers,scanningLayers,scanningStates,enableScanningLayer:(id:string)=>{
    if(layers.some(l=>l.id===id))change({id,visible:true,opacity:effective.find(s=>s.id===id)?.opacity??.18});
    else setScanPreviewIds(ids=>ids.includes(id)?ids:[...ids,id]);
  },states:effective,panelStates,preferences,icnfDatasets,rockTypesOnGeologicalMap:online,features,nativeLayers,nativeRevision:tileRevision,reportNative,statuses:{...display.statuses,...Object.fromEntries(nativeLayers.map(l=>[l.layer.id,nativeReport.statuses[l.layer.id]??'LOADING']))},error:catalogError??error,limited:display.limited,change,rockTypes,filteredEmpty,
    categories:(layer:OverlayLayer)=>selectedCategories(layer,categoryFilters),
    availableCategories:(layer:OverlayLayer)=>new Set(nativeLayers.some(l=>l.layer.id===layer.id)?nativeReport.categories[layer.id]??[]:visibleFeatures.filter(f=>f.layerId===layer.id).map(f=>f.category)),
    setCategories:(layer:OverlayLayer,selected:string[])=>setCategoryFilters(current=>{
      const next={...current,[layer.id]:selected};try{localStorage.setItem(THEMATIC_FILTER_KEY,JSON.stringify(next));}catch{}return next;
    }),
    retry:()=>retryTiles(v=>v+1),zoom:viewport?.zoom,refresh:()=>{refresh(v=>v+1);retryTiles(v=>v+1);}};
}
