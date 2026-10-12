import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import type {Map3DCredentialState,Map3DProvider} from '@topomare/rockdev-contracts';
import type {WorkspaceMapProps} from './workspace-map-types.js';
import {PlaceMap} from './PlaceMap.js';
import {Retained3DMap} from './Retained3DMap.js';
import {DEFAULT_MAP_CAMERA,type MapCamera,type MapViewMode} from './map-view-policy.js';
import {MapCameraHandoff,type CameraReader} from './map-camera-handoff.js';
import {presentWorkspaceMap} from './map-presentation.js';

function readCamera():MapCamera|undefined {
  const raw=new URLSearchParams(window.location.search).get('map');if(!raw)return;
  const [lng,lat,zoom,bearing]=raw.split(',').map(Number);
  if([lng,lat,zoom,bearing].every(n=>n!==undefined&&Number.isFinite(n))&&Math.abs(lng!)<=180&&Math.abs(lat!)<=85&&zoom!>=0&&zoom!<=22)
    return {center:[lng!,lat!],zoom:zoom!,bearing:bearing!};
}
export function WorkspaceMap({viewMode,active,cesiumSelectionRevision,googleSelectionRevision,retryRevision=0,
  cesiumCredentialStates,googleCredentialStates,labelsEnabled,onLoading,onFailure,onAdmissionChange,detailZoomRequest,...rawProps}:WorkspaceMapProps&{
    viewMode:MapViewMode;active:boolean;cesiumSelectionRevision?:number;googleSelectionRevision?:number;retryRevision?:number;labelsEnabled:boolean;
    cesiumCredentialStates?:readonly Map3DCredentialState[];googleCredentialStates?:readonly Map3DCredentialState[];
    onLoading:(loading:boolean)=>void;onFailure:(provider:Map3DProvider,message:string)=>void;
    onAdmissionChange:(provider:Map3DProvider,admitted:boolean)=>void;
    detailZoomRequest?:{zoom:number;revision:number};
  }){
  const props=presentWorkspaceMap(rawProps);
  const initial=useRef(readCamera()),bridge=useRef<MapCameraHandoff|undefined>(undefined);
  bridge.current??=new MapCameraHandoff(viewMode,initial.current??DEFAULT_MAP_CAMERA);
  const [shown,setShown]=useState(viewMode),[request,setRequest]=useState(()=>bridge.current!.snapshot());
  const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const readers=useMemo(()=>Object.fromEntries((['DGT_2D','CESIUM_3D','GOOGLE_3D'] as const).map(mode=>
    [mode,(reader:CameraReader|undefined)=>bridge.current!.register(mode,reader)])) as Record<MapViewMode,(reader:CameraReader|undefined)=>void>,[]);
  useLayoutEffect(()=>{
    if(shown===viewMode)return;
    // The outgoing container is STILL VISIBLE here. Capture its native camera
    // before changing hidden/active or disposing the unbilled MapLibre context.
    setRequest(bridge.current!.transition(viewMode));setShown(viewMode);
  },[viewMode,shown]);
  const lastDetailZoom=useRef<number|undefined>(undefined);
  useEffect(()=>{
    if(!active||!detailZoomRequest||lastDetailZoom.current===detailZoomRequest.revision)return;
    lastDetailZoom.current=detailZoomRequest.revision;
    setRequest(bridge.current!.zoomToMinimum(detailZoomRequest.zoom));
  },[active,detailZoomRequest]);
  useEffect(()=>{
    const pop=()=>{const camera=readCamera();if(camera)setRequest(bridge.current!.locate(camera));};
    window.addEventListener('popstate',pop);
    return()=>{clearTimeout(timer.current);window.removeEventListener('popstate',pop);};
  },[]);
  const publish=(mode:MapViewMode,next:MapCamera)=>{
    bridge.current!.publish(mode,request.revision,next);if(mode!==shown)return;
    clearTimeout(timer.current);timer.current=setTimeout(()=>{
      const current=bridge.current!.snapshot(),url=new URL(window.location.href);
      url.searchParams.set('map',[...current.center,current.zoom,current.bearing].map(String).join(','));
      window.history.replaceState(null,'',url);
    },250);
  };
  return <>
    <div hidden={shown!=='DGT_2D'} data-map-renderer="maplibre">
      <PlaceMap {...props} buildingsEnabled={false} active={active&&shown==='DGT_2D'}
        {...(request.revision>0||initial.current?{cameraRequest:request}:{})}
        registerCameraReader={readers.DGT_2D} onCameraChange={next=>publish('DGT_2D',next)}/>
    </div>
    <div hidden={shown!=='CESIUM_3D'} data-map-renderer="cesium-ion">
      <Retained3DMap {...props} provider="cesium-ion" {...(cesiumSelectionRevision?{selectionRevision:cesiumSelectionRevision}:{})}
        {...(cesiumCredentialStates?{credentialStates:cesiumCredentialStates}:{})}
        active={active&&shown==='CESIUM_3D'} retryRevision={retryRevision} namesEnabled={labelsEnabled}
        cameraRequest={request} registerCameraReader={readers.CESIUM_3D} onCameraChange={next=>publish('CESIUM_3D',next)}
        onAdmissionChange={admitted=>onAdmissionChange('cesium-ion',admitted)} onLoading={onLoading}
        onFailure={message=>onFailure('cesium-ion',message)}/>
    </div>
    <div hidden={shown!=='GOOGLE_3D'} data-map-renderer="google-maps">
      <Retained3DMap {...props} provider="google-maps" {...(googleSelectionRevision?{selectionRevision:googleSelectionRevision}:{})}
        {...(googleCredentialStates?{credentialStates:googleCredentialStates}:{})}
        active={active&&shown==='GOOGLE_3D'} retryRevision={retryRevision} namesEnabled={labelsEnabled}
        cameraRequest={request} registerCameraReader={readers.GOOGLE_3D} onCameraChange={next=>publish('GOOGLE_3D',next)}
        onAdmissionChange={admitted=>onAdmissionChange('google-maps',admitted)} onLoading={onLoading}
        onFailure={message=>onFailure('google-maps',message)}/>
    </div>
  </>;
}
