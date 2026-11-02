import {useGeographyProfile} from './geography-profile.js';
import {LocationControl} from '@topomare/rockexplorer';
import {Button} from 'antd';
import {LocateFixed,LoaderCircle} from 'lucide-react';
import {useLanguage} from './language.js';
import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import type {Map3DCredentialState,Map3DProvider} from '@topomare/rockdev-contracts';
import type {WorkspaceMapProps} from './workspace-map-types.js';
import {PlaceMap} from './PlaceMap.js';
import {deferredWorkflow,workflowChunkUrl} from './deferred-workflow.js';
const Retained3DMap=deferredWorkflow(async()=>({default:(await import('./Retained3DMap.js')).Retained3DMap}),workflowChunkUrl('Retained3DMap'),'Retained3DMap');
import {type MapCamera,type MapViewMode} from './map-view-policy.js';
import {MapCameraHandoff,type CameraReader} from './map-camera-handoff.js';
import {presentWorkspaceMap,stableList} from './map-presentation.js';

function readCamera():MapCamera|undefined {
  const raw=new URLSearchParams(window.location.search).get('map');if(!raw)return;
  const [lng,lat,zoom,bearing]=raw.split(',').map(Number);
  if([lng,lat,zoom,bearing].every(n=>n!==undefined&&Number.isFinite(n))&&Math.abs(lng!)<=180&&Math.abs(lat!)<=85&&zoom!>=0&&zoom!<=22)
    return {center:[lng!,lat!],zoom:zoom!,bearing:bearing!};
}
function ConfiguredWorkspaceMap({configuredCamera,viewMode,active,cesiumSelectionRevision,googleSelectionRevision,retryRevision=0,
  cesiumCredentialStates,googleCredentialStates,labelsEnabled,onLoading,onFailure,onAdmissionChange,...rawProps}:WorkspaceMapProps&{
    configuredCamera:MapCamera;viewMode:MapViewMode;active:boolean;cesiumSelectionRevision?:number;googleSelectionRevision?:number;retryRevision?:number;labelsEnabled:boolean;
    cesiumCredentialStates?:readonly Map3DCredentialState[];googleCredentialStates?:readonly Map3DCredentialState[];
    onLoading:(loading:boolean)=>void;onFailure:(provider:Map3DProvider,message:string)=>void;
    onAdmissionChange:(provider:Map3DProvider,admitted:boolean)=>void;
  }){
  const presented=presentWorkspaceMap({...rawProps,...(rawProps.trailDraft?{approachDraft:rawProps.trailDraft}:{})}),{t}=useLanguage();
  const overlayIds=useRef<readonly string[]|undefined>(undefined);
  overlayIds.current=stableList(overlayIds.current,presented.overlaySourceIds??[]);
  const props={...presented,overlaySourceIds:overlayIds.current as string[]};
  const locationControl=useRef<HTMLDivElement>(null),privateCamera=useRef(false),lastLocate=useRef<number|undefined>(undefined);
  const recentred=useRef<{coordinate:[number,number];mode:MapViewMode}|undefined>(undefined);
  // Centred means the camera still shows the fix it was recentred on: no gesture, no new fix, same renderer.
  const centredOnFix=()=>{const last=recentred.current,fix=props.locationSource?.getSnapshot().fix;if(!privateCamera.current||!last||!fix||last.mode!==shown)return false;
    const latitude=fix.coordinate[1]*Math.PI/180;
    return Math.hypot((fix.coordinate[0]-last.coordinate[0])*111_320*Math.cos(latitude),(fix.coordinate[1]-last.coordinate[1])*110_540)<2;};
  const tapLocation=()=>{if(props.onLocationOff&&(props.locationStatus==='DENIED'||props.locationStatus==='READY'&&centredOnFix()))props.onLocationOff();else props.onLocate?.();};
  const navigationFollow=useRef(false);navigationFollow.current=!!props.navigation?.follow;
  const lastPointer=useRef<{x:number;y:number}|undefined>(undefined);
  const initial=useRef(readCamera()),bridge=useRef<MapCameraHandoff|undefined>(undefined);
  bridge.current??=new MapCameraHandoff(viewMode,initial.current??configuredCamera);
  const [shown,setShown]=useState(viewMode),[request,setRequest]=useState(()=>bridge.current!.snapshot());
  const visited3D=useRef(new Set<MapViewMode>());
  if(shown!=='DGT_2D')visited3D.current.add(shown);
  const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const readers=useMemo(()=>Object.fromEntries((['DGT_2D','CESIUM_3D','GOOGLE_3D'] as const).map(mode=>
    [mode,(reader:CameraReader|undefined)=>bridge.current!.register(mode,reader)])) as Record<MapViewMode,(reader:CameraReader|undefined)=>void>,[]);
  useLayoutEffect(()=>{
    if(shown===viewMode)return;
    // The outgoing container is STILL VISIBLE here. Capture its native camera
    // before changing hidden/active or disposing the unbilled MapLibre context.
    setRequest(bridge.current!.transition(viewMode));setShown(viewMode);
  },[viewMode,shown]);
  useLayoutEffect(()=>{
    const recenter=props.locationRecenterRequest;if(!active||!recenter||lastLocate.current===recenter.revision)return;
    lastLocate.current=recenter.revision;privateCamera.current=true;recentred.current={coordinate:recenter.fix.coordinate,mode:shown};clearTimeout(timer.current);
    const root=locationControl.current?.parentElement,rect=root?.getBoundingClientRect();
    setRequest(bridge.current!.recenterLocation(recenter.fix,rect?.width??640,rect?.height??480,props.mapBottomInset??0));
  },[active,props.locationRecenterRequest,props.mapBottomInset]);
  useEffect(()=>{
    const root=locationControl.current?.parentElement;if(!root)return;
    const mapTarget=(event:Event)=>event.target instanceof Element&&!!event.target.closest('[data-map-renderer]');
    const down=(event:PointerEvent)=>{if(mapTarget(event))lastPointer.current={x:event.clientX,y:event.clientY};};
    const move=(event:PointerEvent)=>{const p=lastPointer.current;if(p&&event.buttons&&Math.hypot(event.clientX-p.x,event.clientY-p.y)>3)privateCamera.current=false;};
    const up=()=>{lastPointer.current=undefined;};
    const manual=(event:Event)=>{if(mapTarget(event))privateCamera.current=false;};
    const key=(event:KeyboardEvent)=>{if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','+','-','='].includes(event.key))manual(event);};
    const click=(event:MouseEvent)=>{if(event.target instanceof Element&&event.target.closest('[data-map-renderer] button'))manual(event);};
    root.addEventListener('pointerdown',down,true);root.addEventListener('pointermove',move,true);root.addEventListener('pointerup',up,true);
    root.addEventListener('wheel',manual,true);root.addEventListener('keydown',key,true);root.addEventListener('click',click,true);
    return()=>{root.removeEventListener('pointerdown',down,true);root.removeEventListener('pointermove',move,true);root.removeEventListener('pointerup',up,true);
      root.removeEventListener('wheel',manual,true);root.removeEventListener('keydown',key,true);root.removeEventListener('click',click,true);};
  },[]);
  useEffect(()=>{
    const pop=()=>{const camera=readCamera();privateCamera.current=false;if(camera)setRequest(bridge.current!.locate(camera));};
    window.addEventListener('popstate',pop);
    return()=>{clearTimeout(timer.current);window.removeEventListener('popstate',pop);};
  },[]);
  const publish=(mode:MapViewMode,next:MapCamera)=>{
    bridge.current!.publish(mode,request.revision,next);if(mode!==shown)return;
    clearTimeout(timer.current);if(privateCamera.current||navigationFollow.current)return;timer.current=setTimeout(()=>{
      if(privateCamera.current||navigationFollow.current)return;
      const current=bridge.current!.snapshot(),url=new URL(window.location.href);
      url.searchParams.set('map',[...current.center,current.zoom,current.bearing].map(String).join(','));
      window.history.replaceState(window.history.state,'',url);
    },250);
  };
  const locationLabel=props.locationStatus==='LOADING'?'Finding your location…':props.locationStatus==='DENIED'?'Location permission denied':
    props.locationStatus==='UNSUPPORTED'?'Location is not supported':props.locationStatus==='INSECURE'?'Location requires a secure connection':
    props.locationStatus==='UNAVAILABLE'?'Location is unavailable':props.locationStatus==='STALE'?'Waiting for a fresh location':
    props.locationStatus==='READY'?'Location active. Tap to recenter; tap again to turn it off.':'Show my location';
  return <>
    {/* Its offset comes from the map frame's --map-location-bottom, which the Legend and Layers column also keeps clear of. */}
    <div ref={locationControl} className="workspace-location-control" hidden={!active}>
      <LocationControl status={props.locationStatus} onClick={tapLocation}/>
    </div>
    <div hidden={shown!=='DGT_2D'} data-map-renderer="maplibre">
      <PlaceMap {...props} buildingsEnabled={false} active={active&&shown==='DGT_2D'}
        cameraRequest={request}
        registerCameraReader={readers.DGT_2D} onCameraChange={next=>publish('DGT_2D',next)}/>
    </div>
    <div hidden={shown!=='CESIUM_3D'} data-map-renderer="cesium-ion">
      {visited3D.current.has('CESIUM_3D')?<Retained3DMap {...props} onUserCameraGesture={()=>{privateCamera.current=false;}} provider="cesium-ion" {...(cesiumSelectionRevision?{selectionRevision:cesiumSelectionRevision}:{})}
        {...(cesiumCredentialStates?{credentialStates:cesiumCredentialStates}:{})}
        active={active&&shown==='CESIUM_3D'} retryRevision={retryRevision} namesEnabled={labelsEnabled}
        cameraRequest={request} registerCameraReader={readers.CESIUM_3D} onCameraChange={next=>publish('CESIUM_3D',next)}
        onAdmissionChange={admitted=>onAdmissionChange('cesium-ion',admitted)} onLoading={onLoading}
        onFailure={message=>onFailure('cesium-ion',message)}/>:null}
    </div>
    <div hidden={shown!=='GOOGLE_3D'} data-map-renderer="google-maps">
      {visited3D.current.has('GOOGLE_3D')?<Retained3DMap {...props} onUserCameraGesture={()=>{privateCamera.current=false;}} provider="google-maps" {...(googleSelectionRevision?{selectionRevision:googleSelectionRevision}:{})}
        {...(googleCredentialStates?{credentialStates:googleCredentialStates}:{})}
        active={active&&shown==='GOOGLE_3D'} retryRevision={retryRevision} namesEnabled={labelsEnabled}
        cameraRequest={request} registerCameraReader={readers.GOOGLE_3D} onCameraChange={next=>publish('GOOGLE_3D',next)}
        onAdmissionChange={admitted=>onAdmissionChange('google-maps',admitted)} onLoading={onLoading}
        onFailure={message=>onFailure('google-maps',message)}/>:null}
    </div>
  </>;
}

export function WorkspaceMap(props:Omit<Parameters<typeof ConfiguredWorkspaceMap>[0],'configuredCamera'>){
  const {profile,error}=useGeographyProfile(),{t,tm}=useLanguage();
  if(!profile)return <div role="status">{error?tm(error):t('Loading map coverage…')}</div>;
  return <ConfiguredWorkspaceMap {...props} configuredCamera={profile.initialCamera}/>;
}
