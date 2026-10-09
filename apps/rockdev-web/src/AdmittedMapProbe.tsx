import {Suspense,useEffect,useRef} from 'react';
import type {Map3DStartResponse} from '@topomare/rockdev-contracts';
import {CesiumMapErrorBoundary,LazyCesiumPlaceMap} from './RuntimeCesiumPlaceMap.js';
import {CesiumRuntimeState} from './cesium-runtime-state.js';
import {Google3DFrame} from './Google3DFrame.js';
import {GooglePlaceMap} from './GooglePlaceMap.js';
import {GoogleMapErrorBoundary} from './GoogleMapErrorBoundary.js';
export function AdmittedMapProbe({attempt,active,onResult}:{attempt:Map3DStartResponse;active:boolean;onResult:(result:'VALID'|'UNKNOWN_ERROR')=>void}){
  const runtime=useRef(new CesiumRuntimeState()),reported=useRef(false),latest=useRef(onResult);latest.current=onResult;
  const live=useRef(false),visible=useRef(active);visible.current=active;
  const report=(result:'VALID'|'UNKNOWN_ERROR')=>{if(live.current&&!reported.current){reported.current=true;runtime.current.finish();latest.current(result);}};
  useEffect(()=>{
    live.current=true;
    runtime.current.watch(()=>visible.current&&!document.hidden,()=>report('UNKNOWN_ERROR'));
    return()=>{live.current=false;setTimeout(()=>{if(!live.current)runtime.current.dispose();},0);};
  },[]);
  const props={active,hierarchyPlaces:[],overlaySourceIds:[],terrainEnabled:false,terrainTool:'NONE' as const,coordinatePicking:false,
    onSelect:()=>{},onCoordinatePick:()=>{},onCameraChange:()=>{},onLoading:()=>{},onReady:()=>report('VALID'),onFailure:()=>report('UNKNOWN_ERROR'),
    namesEnabled:false,poisEnabled:false,cameraRequest:{center:[-9.1427,38.7369] as [number,number],zoom:17,bearing:0,revision:1}};
  return <div className="cesium-account-probe">{attempt.provider==='cesium-ion'?
    <CesiumMapErrorBoundary onFailure={()=>report('UNKNOWN_ERROR')}><Suspense fallback={<div>Loading test…</div>}>
      <LazyCesiumPlaceMap {...props} endpoint={attempt.endpoint} admittedRoot={attempt.root} runtime={runtime.current}/>
    </Suspense></CesiumMapErrorBoundary>:
    <GoogleMapErrorBoundary onFailure={()=>report('UNKNOWN_ERROR')}><Google3DFrame>{frame=><GooglePlaceMap {...props}
      apiKey={attempt.apiKey} frameWindow={frame} labelsEnabled={false}/>}</Google3DFrame></GoogleMapErrorBoundary>}
  </div>;
}
