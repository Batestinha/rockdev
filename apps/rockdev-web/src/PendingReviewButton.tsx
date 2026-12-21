import { Alert, Button } from "@topomare/ui";
import {useEffect,useRef,useState} from 'react';

import {canAcceptReview,saveClimbingBatch} from './climbing-record-api.js';
import {useRockdevOffline} from './RockdevOfflineContext.js';
import {useLanguage} from './language.js';

export function PendingReviewButton({id,revision,onAccepted}:{id:string;revision:number;onAccepted:()=>void}){
  const {actorId,online}=useRockdevOffline(),{t,tm}=useLanguage();
  const [allowedActor,setAllowedActor]=useState<string>(),[busy,setBusy]=useState(false);
  const [error,setError]=useState(''),[retry,setRetry]=useState(0);
  const request=useRef<{id:string;revision:number;mutationId:string}|undefined>(undefined),inFlight=useRef(false);
  useEffect(()=>{
    const controller=new AbortController();setAllowedActor(undefined);setError('');
    if(online)void canAcceptReview(actorId,controller.signal).then(allowed=>{
      if(!controller.signal.aborted&&allowed)setAllowedActor(actorId);
    }).catch(reason=>{if(!controller.signal.aborted)setError(reason instanceof Error?reason.message:String(reason));});
    return ()=>controller.abort();
  },[actorId,online,retry]);
  const submit=async()=>{
    if(!online||allowedActor!==actorId||inFlight.current)return;
    if(request.current?.id!==id||request.current.revision!==revision)request.current={id,revision,mutationId:crypto.randomUUID()};
    inFlight.current=true;setBusy(true);setError('');
    try{
      await saveClimbingBatch({mutationId:request.current.mutationId,reason:'Submit pending review',commands:[{operation:'ACCEPT_REVIEW',id,expectedRevision:revision}]});
      onAccepted();
    }catch(reason){setError(reason instanceof Error?reason.message:String(reason));}
    finally{inFlight.current=false;setBusy(false);}
  };
  return <>{online&&allowedActor===actorId?<Button variant="primary" busy={busy} onClick={()=>void submit()}>{t('Submit review')}</Button>:null}
    {error?<Alert tone="warning" title={tm(error)} action={<Button onClick={()=>setRetry(n=>n+1)}>{t('Retry')}</Button>} />:null}</>;
}
