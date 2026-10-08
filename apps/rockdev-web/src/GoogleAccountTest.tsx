import {useEffect,useRef} from 'react';
import type {Google3DAttempt,Google3DObservation} from '@topomare/rockdev-contracts';
import {Google3DFrame} from './Google3DFrame.js';
import {loadGoogleMaps3D,GOOGLE_AUTH_FAILURE} from './google-maps-loader.js';
import {GoogleMapSession} from './google-map-session.js';

function Probe({frame,attempt,onResult}:{frame:Window;attempt:Google3DAttempt;onResult:(result:Google3DObservation['result'])=>void}){
  const host=useRef<HTMLDivElement>(null),callback=useRef(onResult);callback.current=onResult;
  useEffect(()=>{
    let reported=false;
    const report=(result:Google3DObservation['result'])=>{if(!reported){reported=true;callback.current(result);}};
    const session=new GoogleMapSession({load:()=>loadGoogleMaps3D(attempt.apiKey,frame),
      create:sdk=>new sdk.Map3DElement({center:{lat:38.44,lng:-9.02},range:3000,tilt:45,mode:'SATELLITE'}),
      attach:map=>{map.style.cssText='width:100%;height:100%';host.current?.append(map);
        map.addEventListener('gmp-steadychange',event=>{if((event as Event&{isSteady?:boolean}).isSteady)report('VALID');});},
      onLoading:()=>{},onFailure:(_message,result)=>report(result??'UNKNOWN_ERROR')});
    const auth=()=>session.fail('Google authorization failed','INVALID');frame.addEventListener(GOOGLE_AUTH_FAILURE,auth);
    session.setActive(true);return()=>{reported=true;session.dispose();frame.removeEventListener(GOOGLE_AUTH_FAILURE,auth);};
  },[frame,attempt]);
  return <div ref={host} style={{width:'100%',height:'100%'}}/>;
}
export function GoogleAccountTest(props:{attempt:Google3DAttempt;onResult:(result:Google3DObservation['result'])=>void}){
  return <Google3DFrame>{frame=><Probe {...props} frame={frame}/>}</Google3DFrame>;
}
