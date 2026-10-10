import {Suspense,useRef,useEffect} from 'react';
import type {Cesium3DAttempt,Cesium3DObservation} from '@topomare/rockdev-contracts';
import {CesiumMapErrorBoundary,LazyCesiumPlaceMap} from './RuntimeCesiumPlaceMap.js';
import {useLanguage} from './language.js';
import {CesiumRuntimeState} from './cesium-runtime-state.js';

export function CesiumAccountTest({attempt,onResult}:{attempt:Cesium3DAttempt;onResult:(result:Cesium3DObservation['result'])=>void}){
  const {t}=useLanguage();
  const reported=useRef(false);
  const runtime=useRef(new CesiumRuntimeState());
  const report=(result:Cesium3DObservation['result'])=>{if(reported.current)return;reported.current=true;runtime.current.finish();onResult(result);};
  useEffect(()=>{runtime.current.watch(()=>!document.hidden,()=>report('NETWORK_ERROR'));return()=>runtime.current.dispose();},[]);
  if(!attempt.endpoint)return null;
  return <div className="cesium-account-probe"><CesiumMapErrorBoundary onFailure={()=>report('UNKNOWN_ERROR')}>
    <Suspense fallback={<div role="status">{t('Loading Cesium browser test…')}</div>}>
      <LazyCesiumPlaceMap endpoint={attempt.endpoint} runtime={runtime.current} active hierarchyPlaces={[]} overlaySourceIds={[]} terrainEnabled={false}
        terrainTool="NONE" coordinatePicking={false} onSelect={()=>{}} onCoordinatePick={()=>{}}
        cameraRequest={{center:[-9.1427,38.7369],zoom:17,bearing:0,revision:1}} namesEnabled={false} poisEnabled={false}
        onLoading={()=>{}} onReady={()=>report('VALID')} onFailure={(_message,result)=>report(result??'UNKNOWN_ERROR')}/>
    </Suspense>
  </CesiumMapErrorBoundary></div>;
}
