import {useEffect,useRef,useState,type ComponentProps} from 'react';
import type {Google3DAttempt,Google3DObservation} from '@topomare/rockdev-contracts';
import {Google3DFrame} from './Google3DFrame.js';
import {GooglePlaceMap} from './GooglePlaceMap.js';
import {GoogleMapErrorBoundary} from './GoogleMapErrorBoundary.js';
import {startGoogle3D,observeGoogle3D} from './google-3d-runtime-api.js';

export function RuntimeGooglePlaceMap({selectionRevision,onAdmissionChange,...props}:Omit<ComponentProps<typeof GooglePlaceMap>,'apiKey'|'frameWindow'> & {
  selectionRevision:number;onAdmissionChange?:(admitted:boolean)=>void;
}){
  const [attempt,setAttempt]=useState<Google3DAttempt>();
  const latest=useRef(props);latest.current=props;
  const admissionChange=useRef(onAdmissionChange);admissionChange.current=onAdmissionChange;
  useEffect(()=>{admissionChange.current?.(!!attempt);return()=>admissionChange.current?.(false);},[attempt?.attemptId]);
  const live=useRef(true),sessionId=useRef(crypto.randomUUID());
  const pending=useRef(false),started=useRef(false),observed=useRef(new Set<string>());
  const begin=async(previousAttemptId?:string)=>{
    if(pending.current)return;pending.current=true;started.current=true;
    latest.current.onLoading(true);
    try{
      const next=await startGoogle3D({requestId:crypto.randomUUID(),sessionId:sessionId.current,
        selectionRevision,...(previousAttemptId?{previousAttemptId}:{})});
      if(live.current){
        if(latest.current.active)setAttempt(next);
        else{sessionId.current=crypto.randomUUID();started.current=false;latest.current.onLoading(false);}
      }
    }catch(error){if(live.current){latest.current.onLoading(false);
      latest.current.onFailure(error instanceof Error?error.message:'Google 3D is unavailable. Continue in 2D.');}}
    finally{if(live.current)pending.current=false;}
  };
  useEffect(()=>{live.current=true;return()=>{live.current=false;};},[]);
  useEffect(()=>{if(props.active&&!started.current)void begin();},[props.active]);
  const report=async(result:Google3DObservation['result'],message?:string)=>{
    if(!attempt)return;
    // Stop a failed frame immediately, including late errors after first render.
    if(result!=='VALID')setAttempt(undefined);
    if(observed.current.has(attempt.attemptId)){
      if(result!=='VALID')latest.current.onFailure(message??'Google 3D is unavailable. Continue in 2D.');return;
    }
    observed.current.add(attempt.attemptId);
    try{
      await observeGoogle3D({attemptId:attempt.attemptId,result});
      if(!live.current)return;
      if(result==='INVALID'||result==='UNKNOWN_ERROR'||result==='QUOTA_EXCEEDED'){
        setAttempt(undefined);await begin(attempt.attemptId);
      }else if(result!=='VALID'){latest.current.onFailure(message??'Google 3D is unavailable. Continue in 2D.');}
    }catch{if(live.current&&result!=='VALID')latest.current.onFailure('Google 3D is unavailable. Continue in 2D.');}
  };
  return attempt?<GoogleMapErrorBoundary key={attempt.attemptId} onFailure={message=>void report('UNKNOWN_ERROR',message)}>
    <Google3DFrame>{frame=><GooglePlaceMap {...props} frameWindow={frame} apiKey={attempt.apiKey}
      onReady={()=>void report('VALID')}
      onFailure={(message,result)=>void report(result??'UNKNOWN_ERROR',message)}/>}</Google3DFrame>
  </GoogleMapErrorBoundary>:null;
}
