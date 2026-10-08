import {Component,Suspense,lazy,useEffect,useRef,useState,type ReactNode} from 'react';
import type {Cesium3DAttempt,Cesium3DObservation} from '@topomare/rockdev-contracts';
import type {WorkspaceMapProps} from './workspace-map-types.js';
import {startCesium3D,observeCesium3D,Cesium3DRequestError} from './cesium-3d-runtime-api.js';
import {useLanguage} from './language.js';

export const LazyCesiumPlaceMap=lazy(()=>import('./CesiumPlaceMap.js').then(module=>({default:module.CesiumPlaceMap})));
export class CesiumMapErrorBoundary extends Component<{children:ReactNode;onFailure:(message:string)=>void},{failed:boolean}> {
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true};}
  componentDidCatch(){this.props.onFailure('Cesium 3D could not render this map. Continue in 2D.');}
  render(){return this.state.failed?null:this.props.children;}
}
export function cesiumFailureMessage(result:string){
  return result==='INVALID'?'No enabled Cesium ion account can access Google Photorealistic 3D Tiles. Check Administration → Accounts.':
    result==='QUOTA_EXCEEDED'?'The provider’s 3D quota was reached. Accounts will not be rotated. Continue in 2D and check Cesium ion usage.':
    result==='NETWORK_ERROR'?'The 3D tile service could not be reached. Your map state is retained in 2D.':
    result==='PROVIDER_DRIFT'?'Cesium ion returned an unsupported asset endpoint. Continue in 2D.':
    'This browser could not render the 3D view. Your map state is retained in 2D.';
}
export function RuntimeCesiumPlaceMap({selectionRevision,onAdmissionChange,...props}:WorkspaceMapProps&{
  selectionRevision:number;onAdmissionChange?:(admitted:boolean)=>void;
  onLoading:(loading:boolean)=>void;onFailure:(message:string)=>void;
}){
  const {t}=useLanguage();
  const [attempt,setAttempt]=useState<Cesium3DAttempt>();
  const latest=useRef(props);latest.current=props;
  const admitted=useRef(onAdmissionChange);admitted.current=onAdmissionChange;
  const live=useRef(true),pending=useRef(false),started=useRef(false),session=useRef(crypto.randomUUID());
  const observed=useRef(new Set<string>());
  useEffect(()=>{live.current=true;return()=>{live.current=false;};},[]);
  useEffect(()=>{admitted.current?.(!!attempt?.endpoint);return()=>admitted.current?.(false);},[attempt?.attemptId]);
  const begin=async()=>{
    if(pending.current||started.current)return;pending.current=true;started.current=true;latest.current.onLoading(true);
    let previousAttemptId:string|undefined;
    try{
      for(let pass=0;pass<3;pass++){
        const next=await startCesium3D({requestId:crypto.randomUUID(),sessionId:session.current,selectionRevision,
          ...(previousAttemptId?{previousAttemptId}:{})});
        if(!live.current)return;
        if(next.endpoint){setAttempt(next);return;}
        // Only server-verified authentication failures permit trying the next
        // account. A browser, quota, network, or schema failure never does.
        if(next.failure!=='INVALID'||pass===2||!latest.current.active)throw new Cesium3DRequestError(cesiumFailureMessage(next.failure??'UNKNOWN_ERROR'));
        previousAttemptId=next.attemptId;
      }
    }catch(error){if(live.current){latest.current.onLoading(false);latest.current.onFailure(error instanceof Cesium3DRequestError?error.message:cesiumFailureMessage('NETWORK_ERROR'));}}
    finally{pending.current=false;}
  };
  useEffect(()=>{if(props.active&&!started.current)void begin();},[props.active]);
  const report=(result:Cesium3DObservation['result'],message?:string)=>{
    if(!attempt)return;
    if(!observed.current.has(attempt.attemptId)){
      observed.current.add(attempt.attemptId);
      void observeCesium3D({attemptId:attempt.attemptId,result}).catch(()=>undefined);
    }
    if(result!=='VALID'){setAttempt(undefined);latest.current.onLoading(false);latest.current.onFailure(message??cesiumFailureMessage(result));}
  };
  return attempt?.endpoint?<CesiumMapErrorBoundary key={attempt.attemptId} onFailure={message=>report('UNKNOWN_ERROR',message)}>
    <Suspense fallback={<div role="status">{t('Loading Cesium 3D…')}</div>}>
      <LazyCesiumPlaceMap {...props} endpoint={attempt.endpoint}
        onReady={()=>report('VALID')} onFailure={(message,result)=>report(result??'UNKNOWN_ERROR',
          result==='NETWORK_ERROR'||result==='QUOTA_EXCEEDED'?cesiumFailureMessage(result):message)}/>
    </Suspense>
  </CesiumMapErrorBoundary>:null;
}
