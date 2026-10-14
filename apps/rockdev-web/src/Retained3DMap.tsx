import {Suspense,useEffect,useRef,useState} from 'react';
import type {Map3DCredentialState,Map3DProvider,Map3DStartResponse} from '@topomare/rockdev-contracts';
import type {WorkspaceMapProps} from './workspace-map-types.js';
import {map3DRequest,map3DSession,startMap3D} from './map-3d-api.js';
import {CesiumMapErrorBoundary,LazyCesiumPlaceMap} from './RuntimeCesiumPlaceMap.js';
import {CesiumRuntimeState,publishCesiumDiagnostics} from './cesium-runtime-state.js';
import {Google3DFrame} from './Google3DFrame.js';
import {GooglePlaceMap} from './GooglePlaceMap.js';
import {GoogleMapErrorBoundary} from './GoogleMapErrorBoundary.js';
import {DEFAULT_MAP_CAMERA} from './map-view-policy.js';

export function Retained3DMap({provider,selectionRevision,credentialStates,retryRevision=0,onAdmissionChange,...props}:WorkspaceMapProps&{
  provider:Map3DProvider;selectionRevision?:number;retryRevision?:number;
  credentialStates?:readonly Map3DCredentialState[];
  onAdmissionChange:(admitted:boolean)=>void;onLoading:(loading:boolean)=>void;onFailure:(message:string)=>void;
}){
  const [attempt,setAttempt]=useState<Map3DStartResponse>();
  const [streamRetry,setStreamRetry]=useState(0);
  const latest=useRef(props);latest.current=props;
  const admission=useRef(onAdmissionChange);admission.current=onAdmissionChange;
  const started=useRef(false),live=useRef(false),failed=useRef(false),lastRetry=useRef(`${retryRevision}:${streamRetry}`);
  const session=useRef<ReturnType<typeof map3DSession>|undefined>(undefined);
  const runtime=useRef<CesiumRuntimeState|undefined>(undefined),observed=useRef(false);
  useEffect(()=>{live.current=true;return()=>{
    live.current=false;
    // React's development effect probe is not a new paid session. Dispose
    // only when the mounted owner really goes away (including logout).
    setTimeout(()=>{if(!live.current){runtime.current?.dispose();admission.current(false);}},0);
  };},[]);
  const fail=(message:string)=>{failed.current=true;runtime.current?.finish();latest.current.onLoading(false);admission.current(false);latest.current.onFailure(message);};
  useEffect(()=>{
    if(!attempt||!credentialStates)return;
    const current=credentialStates.find(account=>account.accountId===attempt.accountId);
    if(current?.enabled&&current.credentialVersion===attempt.credentialVersion)return;
    // Security revocation is the sole automatic disposal exception. Quota,
    // account ordering, labels and transient configuration errors never evict.
    runtime.current?.dispose();setAttempt(undefined);
    fail('This map credential was disabled, removed or rotated. Start a new view with an authorized account.');
  },[attempt,credentialStates]);
  useEffect(()=>{
    if(lastRetry.current!==`${retryRevision}:${streamRetry}`){lastRetry.current=`${retryRevision}:${streamRetry}`;
      // Preference changes and healthy instances never consume another load.
      if(failed.current||runtime.current?.unresolvedTileFailures){started.current=false;failed.current=false;observed.current=false;setAttempt(undefined);runtime.current?.dispose();}}
    if(!props.active||started.current||!selectionRevision)return;
    started.current=true;latest.current.onLoading(true);
    session.current=map3DSession();
    const state=new CesiumRuntimeState();runtime.current=state;
    if(provider==='cesium-ion')publishCesiumDiagnostics(state);
    state.enter('admission');
    state.watch(()=>!!latest.current.active&&!document.hidden,()=>{
      if(live.current)fail('The 3D map did not become ready within 45 seconds. Your map position is retained.');
    });
    void startMap3D({requestId:crypto.randomUUID(),...session.current,provider,selectionRevision},state.abort.signal)
      .then(next=>{if(!live.current||runtime.current!==state||failed.current||state.abort.signal.aborted)return;state.enter('engine');setAttempt(next);admission.current(true);})
      .catch(error=>{if(live.current&&runtime.current===state&&!failed.current&&!state.abort.signal.aborted)fail(error.message);});
  },[props.active,selectionRevision,retryRevision,streamRetry,provider]);
  const report=(result:'VALID'|'NETWORK_ERROR'|'QUOTA_EXCEEDED'|'BROWSER_UNSUPPORTED'|'UNKNOWN_ERROR',message?:string)=>{
    if(!attempt||failed.current||!live.current)return;
    runtime.current?.finish();runtime.current?.enter(result==='VALID'?'ready':'failed');
    if(!observed.current){observed.current=true;void map3DRequest('observations',{requestId:attempt.requestId,result}).catch(()=>undefined);}
    if(result==='VALID'){latest.current.onLoading(false);admission.current(true);}
    else fail(message??'The 3D renderer failed. Your map position is retained.');
  };
  if(!attempt)return null;
  if(attempt.provider==='cesium-ion')return <CesiumMapErrorBoundary key={attempt.requestId} onFailure={message=>report('UNKNOWN_ERROR',message)}>
    <Suspense fallback={<div role="status">Loading Cesium 3D…</div>}><LazyCesiumPlaceMap {...props}
      endpoint={attempt.endpoint} admittedRoot={attempt.root} runtime={runtime.current!}
      onRetry={()=>{if(runtime.current?.unresolvedTileFailures)setStreamRetry(value=>value+1);}}
      onReady={()=>report('VALID')} onFailure={(message,result)=>report(result==='VALID'? 'UNKNOWN_ERROR':result??'UNKNOWN_ERROR',message)}/></Suspense>
  </CesiumMapErrorBoundary>;
  return <GoogleMapErrorBoundary key={attempt.requestId} onFailure={message=>report('UNKNOWN_ERROR',message)}>
    <Google3DFrame>{frame=><GooglePlaceMap {...props} apiKey={attempt.apiKey} frameWindow={frame}
      active={!!props.active} labelsEnabled={props.namesEnabled!==false}
      cameraRequest={props.cameraRequest??{...DEFAULT_MAP_CAMERA,revision:0}} onCameraChange={props.onCameraChange??(()=>{})}
      onReady={()=>report('VALID')} onFailure={(message,result)=>report(result==='INVALID'?'UNKNOWN_ERROR':result??'UNKNOWN_ERROR',message)}/>}</Google3DFrame>
  </GoogleMapErrorBoundary>;
}
