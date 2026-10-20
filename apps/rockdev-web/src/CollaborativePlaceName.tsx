import {useLanguage} from './language.js';
import {Alert,Button,Input,Space,Typography,type InputRef} from "antd";
import {useEffect,useRef,useState} from "react";
import {commitField,focusField,readField,releaseField,type LeaseState} from "./collaboration-api.js";
import {useRockdevOffline} from "./RockdevOfflineContext.js";
import {clearConnectedDraft,readConnectedDraft,saveConnectedDraft} from "./connected-draft-store.js";

export function CollaborativePlaceName({placeId,initialName,onSaved}:{placeId:string;initialName:string;onSaved:()=>void}){
  const {t,tm}=useLanguage();
  const offline=useRockdevOffline();
  const target={recordKind:"PLACE" as const,recordId:placeId,fieldKey:"NAME"};
  const journalTarget={...target,actorId:offline.actorId};
  const [hydrated,setHydrated]=useState(false);
  const [name,setName]=useState(initialName);
  const [status,setStatus]=useState("Checking protected drafts…");
  const [current,setCurrent]=useState<{value:string;revision:number}>();
  const lease=useRef<LeaseState|undefined>(undefined);
  const recoveryLeaseId=useRef<string|undefined>(undefined);
  const revision=useRef<number|undefined>(undefined);
  const timer=useRef<number|undefined>(undefined);
  const pending=useRef<{id:string;value:string}|undefined>(undefined);
  const persisting=useRef<Promise<boolean>|undefined>(undefined);
  const focused=useRef(false);
  const saving=useRef(false);
  const inFlight=useRef<Promise<void>|undefined>(undefined);
  const saveDone=useRef<Promise<void>|undefined>(undefined);
  const blocked=useRef(false);
  const input=useRef<InputRef>(null);
  const writeReady=useRef(false);
  const unknownRecoveryBase=useRef(false);
  const latest=useRef(name);latest.current=name;
  const savedValue=useRef(initialName);
  // Reads can outlive both typing and a successful commit. Their response must
  // never restore an older editor value or move the write revision backwards.
  const editGeneration=useRef(0);
  const focusGeneration=useRef(0);
  useEffect(()=>{
    let active=true;
    void readConnectedDraft({actorId:offline.actorId,recordKind:"PLACE",recordId:placeId,fieldKey:"NAME"})
      .then(draft=>{
        if(!active)return;
        if(draft){
          if(typeof draft.value!=="string")throw new Error("The protected name draft has an invalid value");
          setName(draft.value);latest.current=draft.value;
          revision.current=draft.baseRevision;
          unknownRecoveryBase.current=draft.baseRevision===undefined;
          blocked.current=unknownRecoveryBase.current;
          recoveryLeaseId.current=draft.leaseId;
          pending.current={id:draft.mutationId,value:draft.value};
          setStatus("Draft saved on this device; focus to review and save");
        }else setStatus("Focus the name to edit it");
        setHydrated(true);
      }).catch(error=>{if(active)setStatus(`Could not read protected drafts: ${error instanceof Error?error.message:String(error)}`);});
    return()=>{active=false;};
  },[offline.actorId,placeId]);
  const persist=(value:string,baseRevision:number|undefined,id:string)=>{
    const result=saveConnectedDraft(journalTarget,{value,baseRevision,mutationId:id,
      leaseId:lease.current?.leaseId??recoveryLeaseId.current}).then(()=>{
      if(pending.current?.id===id)setStatus("Draft saved on this device");
      return true;
    }).catch(error=>{
      if(pending.current?.id===id)setStatus(`Could not protect draft on this device: ${error instanceof Error?error.message:String(error)}`);
      return false;
    });
    persisting.current=result;
  };
  const save=async()=>{
    if(saving.current||blocked.current||(offline.online&&(!lease.current||!writeReady.current)))return;
    if(!latest.current.trim()){setStatus("Name is required; draft retained locally");return;}
    const value=latest.current.trim();
    if(value===savedValue.current&&!pending.current)return;
    if(!pending.current||pending.current.value!==value)pending.current={id:crypto.randomUUID(),value};
    const attempt=pending.current;
    let finishSave:()=>void=()=>{};
    saveDone.current=new Promise<void>(resolve=>{finishSave=resolve;});
    saving.current=true;setStatus("Saving…");
    let accepted=false;
    try{
      if(persisting.current&&!(await persisting.current)){
        setStatus("Could not protect draft on this device. Retry or copy the name before leaving.");return;
      }
      if(pending.current?.id!==attempt.id)return;
      if(!offline.online){
        const workspace=offline.snapshot?.workspace;
        const base=workspace&&(workspace.schemaVersion===11||(workspace.schemaVersion===12||workspace.schemaVersion===13))?
          workspace.fieldRevisions.find(field=>field.recordKind==="PLACE"&&field.recordId===placeId&&field.fieldKey==="NAME")?.revision:undefined;
        if(!base)throw new Error("Refresh this place before saving its name offline");
        await offline.queueFieldOperation({...target,mutationId:attempt.id,value,expectedFieldRevision:base,
          observedAt:new Date().toISOString()});
        await clearConnectedDraft(journalTarget,attempt.id);
        if(pending.current?.id===attempt.id)pending.current=undefined;
        savedValue.current=value;setStatus("Name saved on this device");onSaved();return;
      }
      if(!lease.current)throw new Error("Focus the name before saving");
      const expectedFieldRevision=revision.current??lease.current.fieldRevision,leaseId=lease.current.leaseId;
      // Protect the exact normalized request before sending it. Typing may have
      // begun before lease acquisition supplied the draft's base revision.
      await saveConnectedDraft(journalTarget,{value,baseRevision:expectedFieldRevision,mutationId:attempt.id,leaseId});
      if(pending.current?.id!==attempt.id)return;
      const write=commitField(target,{mutationId:attempt.id,leaseId,expectedFieldRevision,value});
      inFlight.current=write.then(()=>undefined,()=>undefined);
      const result=await write;
      revision.current=result.fieldRevision;
      accepted=true;
      savedValue.current=value;
      await clearConnectedDraft(journalTarget,attempt.id);
      if(pending.current?.id===attempt.id)pending.current=undefined;
      setStatus("Saved · Mergin projection pending");onSaved();
    }catch(caught){const error=caught as Error&{status?:number;code?:string;
      current?:{value?:string;fieldRevision?:number}};
      if(error.code==="no_change"){
        accepted=true;savedValue.current=value;
        try{await clearConnectedDraft(journalTarget,attempt.id);
          if(pending.current?.id===attempt.id)pending.current=undefined;}
        catch{setStatus("Already saved, but device draft cleanup failed; retry when storage is available");return;}
        setStatus("Already saved");return;
      }
      if(error.code==="field_stale"&&error.current?.fieldRevision){
        blocked.current=true;
        setCurrent({value:String(error.current.value??""),revision:error.current.fieldRevision});
        setStatus("This name changed while you were editing");
      }else setStatus(error.status===423?"Another editor holds the name":error.status===403?
        "Access revoked":`Draft retained: ${error.message}`);
    }finally{
      saving.current=false;
      inFlight.current=undefined;
      finishSave();saveDone.current=undefined;
      if(accepted&&pending.current&&lease.current&&focused.current)
        timer.current=window.setTimeout(()=>void save(),750);
    }
  };
  const onFocus=async()=>{
    focused.current=true;
    writeReady.current=false;
    const generation=++focusGeneration.current;
    if(!offline.online){setStatus("Edit the name and save it on this device");return;}
    try{const acquired=await focusField(target,lease.current?.leaseId??recoveryLeaseId.current);
      if(!focused.current||generation!==focusGeneration.current){void releaseField(target,acquired.leaseId).catch(()=>undefined);return;}
      lease.current=acquired;
      recoveryLeaseId.current=acquired.leaseId;
      const readEditGeneration=editGeneration.current;
      const saved=await readField(target);
      if(!focused.current||generation!==focusGeneration.current)return;
      if(saved.fieldRevision<(revision.current??0)){writeReady.current=true;return;}
      if(pending.current&&(unknownRecoveryBase.current||revision.current===undefined&&String(saved.value??'')!==savedValue.current)){
        blocked.current=true;
        setCurrent({value:String(saved.value??''),revision:saved.fieldRevision});
        setStatus("Resolve the saved name before syncing this draft");return;
      }
      writeReady.current=true;
      if(pending.current&&revision.current!==undefined&&revision.current!==saved.fieldRevision){
        // A lost acknowledgement can leave our own accepted mutation in the
        // journal. Replay its original identity/base before treating the newer
        // revision as another editor's change. Real stale writes still receive
        // field_stale and keep the protected draft for explicit resolution.
        if(blocked.current)return;
        await save();
        if(!blocked.current&&!pending.current&&(revision.current??0)<saved.fieldRevision){
          blocked.current=true;
          setCurrent({value:String(saved.value??""),revision:saved.fieldRevision});
          setStatus("Resolve the saved name before syncing this draft");
        }
        return;
      }
      revision.current=saved.fieldRevision;
      blocked.current=false;
      if(!pending.current&&readEditGeneration===editGeneration.current){
        const value=String(saved.value??"");
        setName(value);latest.current=value;savedValue.current=value;
      }
      setStatus("Editing");
      if(pending.current){persist(pending.current.value,saved.fieldRevision,pending.current.id);
        timer.current=window.setTimeout(()=>void save(),750);}
    }catch(caught){setStatus(caught instanceof Error?caught.message:"Could not lock the name");}
  };
  const onBlur=async()=>{
    focused.current=false;const generation=++focusGeneration.current;if(timer.current)clearTimeout(timer.current);
    if(!offline.online){
      if(persisting.current)await persisting.current;
      if(lease.current&&!focused.current&&generation===focusGeneration.current){const id=lease.current.leaseId;lease.current=undefined;
        void releaseField(target,id).catch(()=>undefined);}
      return;
    }
    if(saveDone.current)await saveDone.current;
    await save();if(lease.current&&!focused.current&&generation===focusGeneration.current){const id=lease.current.leaseId;lease.current=undefined;
      void releaseField(target,id).catch(()=>undefined);}
  };
  const refocusName=()=>{if(focused.current)void onFocus();else input.current?.focus();};
  useEffect(()=>{
    const renew=window.setInterval(()=>{if(focused.current&&lease.current)void focusField(target,lease.current.leaseId)
      .then(acquired=>{lease.current=acquired;})
      .catch(()=>setStatus("Connection lost; draft retained locally"));},15_000);
    return()=>{clearInterval(renew);if(timer.current)clearTimeout(timer.current);
      focused.current=false;focusGeneration.current++;writeReady.current=false;
      if(lease.current)void releaseField(target,lease.current.leaseId).catch(()=>undefined);};
  },[placeId]);
  useEffect(()=>{
    if(!offline.online||status!=="Saved · Mergin projection pending")return;
    const poll=window.setInterval(()=>void readField(target).then(field=>{
      if(field.projection==="VERIFIED")setStatus(current=>current==="Saved · Mergin projection pending"?
        "Saved · Mergin projection verified":current);
      else if(field.projection==="FAILED")setStatus(current=>current==="Saved · Mergin projection pending"?
        "Saved · Mergin projection failed":current);
    }).catch(()=>undefined),5_000);
    return()=>window.clearInterval(poll);
  },[offline.online,placeId,status]);
  return <Space direction="vertical" style={{width:"100%"}}>
    <Input ref={input} aria-label={t("Place name")} autoFocus disabled={!hydrated} maxLength={240} value={name}
      onFocus={()=>void onFocus()} onBlur={()=>void onBlur()}
      onChange={event=>{const value=event.target.value;setName(value);latest.current=value;
        editGeneration.current++;
        const id=crypto.randomUUID();pending.current={id,value};
        persist(value,revision.current,id);
        if(timer.current)clearTimeout(timer.current);
        if(offline.online)timer.current=window.setTimeout(()=>void save(),750);}}/>
    {!offline.online?<Button type="primary" disabled={!offline.canCapture("rockdev.location.transition")||unknownRecoveryBase.current} onClick={()=>void save()}>{t("Save name on device")}</Button>:null}
    {unknownRecoveryBase.current&&!current?<Alert type="info" message={t('Review this retained name draft before saving it.')}
      description={offline.online?<Button onClick={refocusName}>{t('Review saved name')}</Button>:t('Connect to review and save this draft.')}/>:null}
    <Typography.Text type={status.startsWith("Draft")||status.includes("revoked")||status.includes("Another")||
      status.includes("projection failed")?"danger":"secondary"}>
      {tm(status)}</Typography.Text>
    {current?<Alert type="warning" message={t("Resolve name conflict")} description={<Space direction="vertical">
      <span>{t("Current: {value1}", {value1: current.value})}</span><span>{t("Your draft: {value1}", {value1: name})}</span><Space>
        <Button size="small" onClick={()=>{setName(current.value);latest.current=current.value;
          const previousId=pending.current?.id;
          revision.current=current.revision;pending.current=undefined;blocked.current=false;unknownRecoveryBase.current=false;
          savedValue.current=current.value;setCurrent(undefined);
          if(previousId)void clearConnectedDraft(journalTarget,previousId).catch(error=>
            setStatus(`Could not discard device draft: ${error instanceof Error?error.message:String(error)}`));}}>{t("Use current")}</Button>
        <Button size="small" onClick={()=>{revision.current=current.revision;blocked.current=false;unknownRecoveryBase.current=false;
          pending.current={id:crypto.randomUUID(),value:latest.current.trim()};
          persist(latest.current,current.revision,pending.current.id);
          setCurrent(undefined);refocusName();if(lease.current)void save();}}>{t("Save my draft")}</Button>
      </Space></Space>}/>:null}
  </Space>;
}
