import {Alert,Button,Input,Space,Typography} from "antd";
import {useEffect,useRef,useState} from "react";
import {commitField,focusField,readField,releaseField,type LeaseState} from "./collaboration-api.js";
import {useRockdevOffline} from "./RockdevOfflineContext.js";

export function CollaborativePlaceName({placeId,initialName,onSaved}:{placeId:string;initialName:string;onSaved:()=>void}){
  const offline=useRockdevOffline();
  const target={recordKind:"PLACE" as const,recordId:placeId,fieldKey:"NAME"};
  const storageKey=`rockdev:field-draft:${placeId}:NAME`;
  const [savedDraft]=useState<{value:string;baseRevision?:number;mutationId:string}|undefined>(()=>{
    try{const raw=sessionStorage.getItem(storageKey);if(!raw)return undefined;
      const parsed=JSON.parse(raw) as {value?:unknown;baseRevision?:unknown;mutationId?:unknown};
      if(typeof parsed.value==="string"&&typeof parsed.mutationId==="string")return {
        value:parsed.value,mutationId:parsed.mutationId,
        ...(typeof parsed.baseRevision==="number"?{baseRevision:parsed.baseRevision}:{})};
    }catch{/* No usable draft. */}
    return undefined;
  });
  const [name,setName]=useState(savedDraft?.value??initialName);
  const [status,setStatus]=useState("Focus the name to edit it");
  const [current,setCurrent]=useState<{value:string;revision:number}>();
  const lease=useRef<LeaseState|undefined>(undefined);
  const revision=useRef<number|undefined>(savedDraft?.baseRevision??(
    offline.snapshot?.workspace.schemaVersion===11?offline.snapshot.workspace.fieldRevisions.find(field=>
      field.recordKind==="PLACE"&&field.recordId===placeId&&field.fieldKey==="NAME")?.revision:undefined));
  const timer=useRef<number|undefined>(undefined);
  const pending=useRef<{id:string;value:string}|undefined>(savedDraft?{
    id:savedDraft.mutationId,value:savedDraft.value}:undefined);
  const queuedId=useRef<string|undefined>(undefined);
  const focused=useRef(false);
  const saving=useRef(false);
  const inFlight=useRef<Promise<void>|undefined>(undefined);
  const blocked=useRef(false);
  const latest=useRef(name);latest.current=name;
  const savedValue=useRef(initialName);
  const save=async()=>{
    if(saving.current||blocked.current||!lease.current)return;
    if(!latest.current.trim()){setStatus("Name is required; draft retained locally");return;}
    const value=latest.current.trim();
    if(value===savedValue.current&&!pending.current)return;
    if(!pending.current||pending.current.value!==value)pending.current={id:crypto.randomUUID(),value};
    const attempt=pending.current;saving.current=true;setStatus("Saving…");
    let accepted=false;
    try{
      const write=commitField(target,{mutationId:attempt.id,leaseId:lease.current.leaseId,
        expectedFieldRevision:revision.current??lease.current.fieldRevision,value});
      inFlight.current=write.then(()=>undefined,()=>undefined);
      const result=await write;
      revision.current=result.fieldRevision;
      accepted=true;
      savedValue.current=value;
      if(latest.current.trim()===attempt.value){pending.current=undefined;
        try{sessionStorage.removeItem(storageKey);}catch{/* Draft remains in memory. */}}
      setStatus("Saved · Mergin projection pending");onSaved();
    }catch(caught){const error=caught as Error&{status?:number;code?:string;
      current?:{value?:string;fieldRevision?:number}};
      if(error.code==="no_change"){
        accepted=true;savedValue.current=value;
        if(pending.current?.id===attempt.id){pending.current=undefined;
          try{sessionStorage.removeItem(storageKey);}catch{/* Keep memory draft. */}}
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
      if(accepted&&pending.current&&lease.current&&focused.current)
        timer.current=window.setTimeout(()=>void save(),750);
    }
  };
  const onFocus=async()=>{
    focused.current=true;
    if(!offline.online){setStatus("Offline draft; save on this device when you leave the field");return;}
    try{const acquired=await focusField(target,lease.current?.leaseId);
      if(!focused.current){void releaseField(target,acquired.leaseId);return;}
      lease.current=acquired;
      const saved=await readField(target);
      if(!focused.current)return;
      if(pending.current&&revision.current!==saved.fieldRevision){
        blocked.current=true;
        setCurrent({value:String(saved.value??""),revision:saved.fieldRevision});
        setStatus("Resolve the saved name before syncing this draft");
        return;
      }
      revision.current=saved.fieldRevision;
      blocked.current=false;
      if(!pending.current){
        const value=String(saved.value??"");
        setName(value);latest.current=value;savedValue.current=value;
      }
      setStatus("Editing");
      if(pending.current)timer.current=window.setTimeout(()=>void save(),750);
    }catch(caught){setStatus(caught instanceof Error?caught.message:"Could not lock the name");}
  };
  const onBlur=async()=>{
    focused.current=false;if(timer.current)clearTimeout(timer.current);
    if(!offline.online&&pending.current&&pending.current.id!==queuedId.current){
      try{await offline.queueFieldOperation({recordKind:"PLACE",recordId:placeId,fieldKey:"NAME",
        mutationId:pending.current.id,expectedFieldRevision:revision.current??1,
        value:pending.current.value,observedAt:new Date().toISOString()});
        queuedId.current=pending.current.id;
        setStatus("Offline draft queued for grant and revision checks");}
      catch(caught){setStatus(caught instanceof Error?caught.message:"Offline draft retained locally");}
      if(lease.current){const id=lease.current.leaseId;lease.current=undefined;
        void releaseField(target,id);}
      return;
    }
    if(saving.current&&inFlight.current)await inFlight.current;
    await save();if(lease.current){const id=lease.current.leaseId;lease.current=undefined;
      void releaseField(target,id);}
  };
  useEffect(()=>{
    const renew=window.setInterval(()=>{if(focused.current&&lease.current)void focusField(target,lease.current.leaseId)
      .then(acquired=>{lease.current=acquired;})
      .catch(()=>setStatus("Connection lost; draft retained locally"));},15_000);
    return()=>{clearInterval(renew);if(timer.current)clearTimeout(timer.current);
      if(lease.current)void releaseField(target,lease.current.leaseId);};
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
    <Input aria-label="Place name" autoFocus maxLength={240} value={name}
      onFocus={()=>void onFocus()} onBlur={()=>void onBlur()}
      onChange={event=>{const value=event.target.value;setName(value);latest.current=value;
        const id=crypto.randomUUID();pending.current={id,value};queuedId.current=undefined;
        try{sessionStorage.setItem(storageKey,JSON.stringify({value,
          baseRevision:revision.current??lease.current?.fieldRevision,mutationId:id}));}
        catch{/* Keep memory draft. */}
        if(timer.current)clearTimeout(timer.current);
        timer.current=window.setTimeout(()=>void save(),750);}}/>
    <Typography.Text type={status.startsWith("Draft")||status.includes("revoked")||status.includes("Another")||
      status.includes("projection failed")?"danger":"secondary"}>
      {status}</Typography.Text>
    {current?<Alert type="warning" message="Resolve name conflict" description={<Space direction="vertical">
      <span>Current: {current.value}</span><span>Your draft: {name}</span><Space>
        <Button size="small" onClick={()=>{setName(current.value);latest.current=current.value;
          revision.current=current.revision;pending.current=undefined;blocked.current=false;
          savedValue.current=current.value;setCurrent(undefined);
          try{sessionStorage.removeItem(storageKey);}catch{/* Keep memory draft. */}}}>Use current</Button>
        <Button size="small" onClick={()=>{revision.current=current.revision;blocked.current=false;
          pending.current={id:crypto.randomUUID(),value:latest.current.trim()};
          try{sessionStorage.setItem(storageKey,JSON.stringify({value:latest.current,
            baseRevision:current.revision,mutationId:pending.current.id}));}
          catch{/* Keep memory draft. */}
          setCurrent(undefined);if(lease.current)void save();else if(focused.current)void onFocus();}}>Save my draft</Button>
      </Space></Space>}/>:null}
  </Space>;
}
