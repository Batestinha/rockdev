import {useRopedSource} from './roped-source.js';
import {ProblemDescriptionInput} from './ProblemDescriptionInput.js';
import {UnverifiedTag,type ProblemReference} from '@topomare/rockexplorer';
import type {VerificationEntry} from '@topomare/rockexplorer/climbing/unverified';
import {useLanguage} from './language.js';
import {FontGradeSelect} from "./FontGradeSelect.js";
import {canonicalJson,ROCKDEV_LINE_COLORS,ROCKDEV_DEFAULT_LINE_COLOR,type RockdevProblemRecordV2} from "@topomare/rockdev-contracts";
import {Alert,Button,Checkbox,Input,InputNumber,Select,Space,Tag,Typography} from "antd";
import {useCallback,useEffect,useRef,useState} from "react";
import {commitField,focusField,readField,releaseField,type LeaseState} from "./collaboration-api.js";
import {useRockdevOffline} from "./RockdevOfflineContext.js";
import {clearConnectedDraft,readConnectedDraft,saveConnectedDraft,type ConnectedFieldDraft} from "./connected-draft-store.js";

type Key="PROBLEM_NAME"|"GRADE_VALUE"|"DESCRIPTION"|"LINE_COLOR"|"CHARACTERISTIC_LANDING"|
  "CHARACTERISTIC_HIGHBALL"|"CHARACTERISTIC_TIDE_DEPENDENT";
type State={value:unknown;status:"idle"|"focused"|"saving"|"saved"|"locked"|"stale"|"revoked"|"offline";
  message?:string|undefined;current?:unknown;currentRevision?:number|undefined};
type Slot={lease?:LeaseState|undefined;recoveryLeaseId?:string|undefined;focused:boolean;timer?:number|undefined;pendingId?:string|undefined;pendingValue?:unknown;
  saving:boolean;inFlight?:Promise<void>|undefined;saveDone?:Promise<void>|undefined;blocked:boolean;revision?:number|undefined;
  durable?:Promise<boolean>|undefined;focusDone?:Promise<void>|undefined;ready:boolean};
const keys:Key[]=["PROBLEM_NAME","GRADE_VALUE","DESCRIPTION","LINE_COLOR","CHARACTERISTIC_LANDING",
  "CHARACTERISTIC_HIGHBALL","CHARACTERISTIC_TIDE_DEPENDENT"];
const labels:Record<Key,string>={PROBLEM_NAME:"Problem name",GRADE_VALUE:"Font grade",DESCRIPTION:"Description",LINE_COLOR:"Line color",
  CHARACTERISTIC_LANDING:"Landing",CHARACTERISTIC_HIGHBALL:"Highball",CHARACTERISTIC_TIDE_DEPENDENT:"Tide dependent"};
type EditableProblem=Pick<RockdevProblemRecordV2,"id"|"problemName"|"gradeSystem"|"gradeValue"|"description"|"lineColor"|"characteristics">;
function initial(problem:EditableProblem,key:Key):unknown{
  if(key==="LINE_COLOR")return problem.lineColor??ROCKDEV_DEFAULT_LINE_COLOR;
  if(key==="PROBLEM_NAME")return problem.problemName;
  if(key==="GRADE_VALUE")return problem.gradeValue;
  if(key==="DESCRIPTION")return problem.description;
  const characteristic=problem.characteristics.find(item=>`CHARACTERISTIC_${item.key}`===key);
  return characteristic?{key:characteristic.key,valueSchemaVersion:characteristic.valueSchemaVersion,
    value:characteristic.value}:null;
}
function characteristic(key:"LANDING"|"HIGHBALL"|"TIDE_DEPENDENT",value:unknown){
  return value===null?null:{key,valueSchemaVersion:1,value};
}
/** `roped` marks a route or pitch line: its grade is the owner record's original grade, edited in the route editor,
 * never a Font grade, and boulder-only characteristics (landing, highball) do not apply to it. */
export function CollaborativeProblemEditor({problem,onActivity,metadataOnly=false,references=[],roped}:{references?:readonly ProblemReference[]|undefined;problem:EditableProblem;onActivity:()=>void;metadataOnly?:boolean;
  roped?:{grade?:string|undefined;gradeVerification?:VerificationEntry|undefined;onEdit?:(()=>void)|undefined}|undefined}){
  const {t}=useLanguage();
  const offline=useRockdevOffline();
  const {loadRecord}=useRopedSource();
  const [rating,setRating]=useState<{editable:boolean;value:string|null}>({editable:false,value:problem.gradeValue??null});
  useEffect(()=>{const controller=new AbortController();setRating({editable:false,value:problem.gradeValue??null});
    void loadRecord(problem.id,controller.signal).then(record=>{if(!controller.signal.aborted)setRating({editable:record.ratings?.grade.editableInRockDev===true,value:record.grade?.value??null});}).catch(()=>undefined);
    return()=>controller.abort();
  },[problem.id,loadRecord]);
  const [hydrated,setHydrated]=useState(false);
  const [fields,setFields]=useState<Record<Key,State>>(()=>Object.fromEntries(keys.map(key=>[key,
    {value:initial(problem,key),status:"idle"}])) as Record<Key,State>);
  const slots=useRef<Record<Key,Slot>>(Object.fromEntries(keys.map(key=>[key,
    {focused:false,saving:false,blocked:false,ready:false}])) as Record<Key,Slot>);
  const alive=useRef(true);
  const displayed=useRef(fields);displayed.current=fields;
  const update=(key:Key,change:Partial<State>)=>{
    if(alive.current)setFields(current=>({...current,[key]:{...current[key],...change}}));
  };
  const target=useCallback((key:Key)=>({recordKind:"PROBLEM" as const,recordId:problem.id,fieldKey:key}),[problem.id]);
  const journalTarget=useCallback((key:Key)=>({...target(key),actorId:offline.actorId}),[offline.actorId,target]);

  useEffect(()=>{
    let active=true;
    setHydrated(false);
    void Promise.all(keys.map(async key=>({key,draft:await readConnectedDraft(journalTarget(key))})))
      .then(entries=>{
        if(!active)return;
        for(const {key,draft} of entries){
          if(!draft)continue;
          const slot=slots.current[key];
          slot.pendingId=draft.mutationId;slot.pendingValue=draft.value;slot.revision=draft.baseRevision;
          slot.recoveryLeaseId=draft.leaseId;
          update(key,{value:draft.value,status:"offline",message:"Draft saved on this device; focus to review and save"});
        }
        setHydrated(true);
      }).catch(error=>{
        if(active)for(const key of keys)update(key,{status:"offline",message:`Could not read protected drafts: ${error instanceof Error?error.message:String(error)}`});
      });
    return()=>{active=false;};
  },[journalTarget]);

  const persist=useCallback((key:Key,value:unknown,baseRevision:number|undefined,mutationId:string)=>{
    const slot=slots.current[key];
    const draft:ConnectedFieldDraft={value,baseRevision,mutationId,
      leaseId:slot.lease?.leaseId??slot.recoveryLeaseId};
    const durable=saveConnectedDraft(journalTarget(key),draft).then(()=>{
      if(alive.current&&slot.pendingId===mutationId)update(key,{message:"Draft saved on this device"});
      return true;
    }).catch(error=>{
      if(alive.current&&slot.pendingId===mutationId)update(key,{status:"offline",
        message:`Could not protect draft on this device: ${error instanceof Error?error.message:String(error)}`});
      return false;
    });
    slot.durable=durable;
    return durable;
  },[journalTarget]);

  useEffect(()=>{
    for(const key of keys){
      const slot=slots.current[key];
      if(!slot.focused&&slot.pendingValue===undefined&&!slot.blocked)
        update(key,{value:initial(problem,key),status:"idle",message:undefined});
    }
  },[problem]);

  const save=useCallback(async(key:Key)=>{
    const slot=slots.current[key];
    if(slot.saving||slot.blocked||!slot.ready||!slot.lease||slot.pendingValue===undefined)return;
    const value=slot.pendingValue,mutationId=slot.pendingId;
    if(!mutationId)return;
    let finishSave:()=>void=()=>{};
    slot.saveDone=new Promise<void>(resolve=>{finishSave=resolve;});
    slot.saving=true;update(key,{status:"saving",message:undefined});
    const durable=slot.durable;
    let accepted=false;
    try{
      if(durable&&!(await durable)){
        update(key,{status:"offline",message:"Could not protect draft on this device. Retry or copy the text before leaving."});
        return;
      }
      if(slot.pendingId!==mutationId)return;
      const write=commitField(target(key),{mutationId,leaseId:slot.lease.leaseId,
        expectedFieldRevision:slot.revision??slot.lease.fieldRevision,value});
      slot.inFlight=write.then(()=>undefined,()=>undefined);
      const result=await write;
      slot.revision=result.fieldRevision;
      accepted=true;
      await clearConnectedDraft(journalTarget(key),mutationId);
      if(slot.pendingId===mutationId){slot.pendingValue=undefined;slot.pendingId=undefined;}
      if(alive.current)update(key,{status:"saved",message:key==="LINE_COLOR"?"Saved · preview updating":"Saved · Mergin projection pending"});
      onActivity();
    }catch(caught){
      const error=caught as Error&{code?:string;status?:number;current?:{fieldRevision?:number;value?:unknown}};
      if(error.code==="no_change"){
        accepted=true;
        try{await clearConnectedDraft(journalTarget(key),mutationId);
          if(slot.pendingId===mutationId){slot.pendingValue=undefined;slot.pendingId=undefined;}}
        catch{update(key,{status:"offline",message:"Already saved, but device draft cleanup failed; retry when storage is available"});return;}
        if(alive.current)update(key,{status:"saved",message:"Already saved"});
        return;
      }
      if(error.code==="field_stale")slot.blocked=true;
      if(alive.current)update(key,{status:error.status===423?"locked":error.status===403?"revoked":
        error.code==="field_stale"?"stale":"offline",message:error.message,
        ...(error.code==="field_stale"?{current:error.current?.value,currentRevision:error.current?.fieldRevision}:{})});
    }finally{
      slot.saving=false;
      slot.inFlight=undefined;
      finishSave();slot.saveDone=undefined;
      if(accepted&&slot.pendingValue!==undefined&&!slot.blocked&&slot.lease&&slot.focused)
        slot.timer=window.setTimeout(()=>void save(key),750);
    }
  },[journalTarget,onActivity,target]);

  const focus=useCallback((key:Key):Promise<void>=>{
    const slot=slots.current[key];slot.focused=true;
    if(slot.focusDone)return slot.focusDone;
    if(!offline.online){update(key,{status:"offline",message:"Connection required; your draft stays on this device"});return Promise.resolve();}
    // A checkbox changes immediately after focus, before the lease/read returns.
    // Bind that fresh edit to the displayed baseline, while recovered drafts
    // still require their original revision or explicit conflict resolution.
    const baseline=displayed.current[key].value,hadDraft=slot.pendingValue!==undefined;
    slot.ready=false;
    const done=(async()=>{try{
      const lease=await focusField(target(key),slot.lease?.leaseId??slot.recoveryLeaseId);
      if(!slot.focused&&slot.pendingValue===undefined){void releaseField(target(key),lease.leaseId).catch(()=>undefined);return;}
      slot.lease=lease;
      slot.recoveryLeaseId=lease.leaseId;
      const current=await readField(target(key));
      slot.ready=true;
      if(slot.pendingValue!==undefined&&slot.revision===undefined&&!hadDraft&&
        canonicalJson(baseline)===canonicalJson(current.value)){
        slot.revision=current.fieldRevision;
        if(slot.pendingId)await persist(key,slot.pendingValue,current.fieldRevision,slot.pendingId);
      }
      if(slot.pendingValue!==undefined && slot.revision!==current.fieldRevision){
        slot.blocked=true;
        update(key,{status:"stale",message:"Resolve the saved value before syncing this draft",
          current:current.value,currentRevision:current.fieldRevision});
        return;
      }
      slot.blocked=false;
      slot.revision=current.fieldRevision;
      if(slot.pendingValue===undefined)update(key,{value:current.value,status:"focused",message:undefined});
      else {update(key,{status:"focused",message:undefined});
        if(slot.focused)slot.timer=window.setTimeout(()=>void save(key),750);}
    }catch(caught){const error=caught as Error&{status?:number};
      slot.ready=false;
      update(key,{status:error.status===423?"locked":error.status===403?"revoked":"offline",message:error.message});}
    })();
    slot.focusDone=done;
    void done.finally(()=>{if(slot.focusDone===done)slot.focusDone=undefined;});
    return done;
  },[offline.online,persist,save,target]);
  const change=useCallback((key:Key,value:unknown)=>{
    // Some pointer interactions toggle a checkbox without focusing its input.
    // Acquire before recording the edit so the original displayed value is held.
    if(!slots.current[key].focused&&!slots.current[key].focusDone)void focus(key);
    const slot=slots.current[key];slot.pendingValue=value;slot.pendingId=crypto.randomUUID();
    if(slot.timer)window.clearTimeout(slot.timer);
    void persist(key,value,slot.revision??slot.lease?.fieldRevision,slot.pendingId);
    update(key,{value,status:slot.blocked?"stale":slot.lease?"focused":"offline",
      ...(slot.blocked?{}:{message:"Protecting draft on this device…"})});
    if(slot.lease&&slot.ready&&!slot.blocked)slot.timer=window.setTimeout(()=>void save(key),750);
  },[focus,persist,save]);
  const blur=useCallback(async(key:Key)=>{
    const slot=slots.current[key];slot.focused=false;
    if(slot.timer)window.clearTimeout(slot.timer);
    if(slot.focusDone)await slot.focusDone;
    if(slot.focused)return;
    if(!offline.online){
      if(slot.durable)await slot.durable;
      if(slot.lease){const lease=slot.lease;slot.lease=undefined;slot.ready=false;void releaseField(target(key),lease.leaseId).catch(()=>undefined);}
      return;
    }
    if(slot.saveDone)await slot.saveDone;
    if(slot.focused)return;
    if(slot.pendingValue!==undefined&&slot.lease)await save(key);
    if(slot.lease&&!slot.focused){const lease=slot.lease;slot.lease=undefined;slot.ready=false;void releaseField(target(key),lease.leaseId).catch(()=>undefined);}
  },[offline.online,save,target]);
  const finishOnClose=useRef(blur);finishOnClose.current=blur;
  useEffect(()=>{
    alive.current=true;
    const timer=window.setInterval(()=>{
      for(const key of keys){const slot=slots.current[key];
        if(slot.focused&&slot.lease)void focusField(target(key),slot.lease.leaseId).then(lease=>{
          slot.lease=lease;
        }).catch(()=>update(key,{status:"offline",message:"Connection lost; draft retained locally"}));
      }
    },15_000);
    return()=>{alive.current=false;window.clearInterval(timer);
      for(const key of keys)void finishOnClose.current(key);
    };
  },[target]);
  useEffect(()=>{
    if(!offline.online)return;
    const pending=keys.filter(key=>fields[key].status==="saved"&&
      fields[key].message==="Saved · Mergin projection pending");
    if(!pending.length)return;
    const poll=window.setInterval(()=>{
      for(const key of pending)void readField(target(key)).then(field=>{
        if(!alive.current)return;
        const message=field.projection==="VERIFIED"?"Saved · Mergin projection verified":
          field.projection==="FAILED"?"Saved · Mergin projection failed":undefined;
        if(message)setFields(current=>current[key].status==="saved"&&
          current[key].message==="Saved · Mergin projection pending"?
          {...current,[key]:{...current[key],message}}:current);
      }).catch(()=>undefined);
    },5_000);
    return()=>window.clearInterval(poll);
  },[fields,offline.online,target]);

  const status=(key:Key)=>fields[key].status==="idle"?null:<Typography.Text type={
    ["stale","locked","revoked","offline"].includes(fields[key].status)||
      fields[key].message?.includes("projection failed")?"danger":"secondary"}>
    {t(fields[key].message??({focused:"Editing",saving:"Saving…",saved:"Saved · Mergin projection pending",
      locked:"Locked by another editor",stale:"Newer saved value",revoked:"Access revoked",offline:"Offline draft retained"} as Record<string,string>)[fields[key].status]??fields[key].status)}
  </Typography.Text>;
  const resolve=(key:Key,useDraft:boolean)=>{
    const state=fields[key],slot=slots.current[key];
    if(useDraft&&state.currentRevision){slot.revision=state.currentRevision;slot.blocked=false;
      slot.pendingId=crypto.randomUUID();slot.pendingValue=state.value;
      void persist(key,state.value,state.currentRevision,slot.pendingId);
      update(key,{status:"focused",message:undefined});
      if(slot.lease&&slot.ready)void save(key);else void focus(key).then(()=>blur(key));
      return;}
    const previousId=slot.pendingId;
    slot.pendingValue=undefined;slot.pendingId=undefined;slot.blocked=false;
    slot.revision=state.currentRevision;
    if(previousId)void clearConnectedDraft(journalTarget(key),previousId).catch(error=>
      update(key,{status:"offline",message:`Could not discard device draft: ${error instanceof Error?error.message:String(error)}`}));
    update(key,{value:state.current,status:"idle",message:undefined});
  };
  const conflict=(key:Key)=>fields[key].status==="stale"?<Alert type="warning" showIcon
    message={t("{value1} changed while you were editing", {value1: t(labels[key])})}
    description={<Space direction="vertical"><span>{t("Current: {value1}", {value1: JSON.stringify(fields[key].current)})}</span>
      <span>{t("Your draft: {value1}", {value1: JSON.stringify(fields[key].value)})}</span><Space>
        <Button size="small" onClick={()=>resolve(key,false)}>{t("Use current")}</Button>
        <Button size="small" onClick={()=>resolve(key,true)}>{t("Save my draft")}</Button>
      </Space></Space>}/>:null;
  const scalar=(key:Key,textarea=false)=><div className="collaboration-field" key={key}>
    <label htmlFor={`${problem.id}-${key}`}>{t(labels[key])}</label>
    {key==="GRADE_VALUE"&&(!problem.gradeSystem||problem.gradeSystem.toUpperCase()==='FONT')?<FontGradeSelect id={`${problem.id}-${key}`} value={String(fields[key].value??"")} disabled={!hydrated||!rating.editable}
      onFocus={()=>void focus(key)} onBlur={()=>void blur(key)} onChange={value=>change(key,value||null)}/>:
      textarea?<ProblemDescriptionInput id={`${problem.id}-${key}`} references={references.filter(reference=>reference.id!==problem.id)} value={String(fields[key].value??"")}
      required disabled={!hydrated} onFocus={()=>void focus(key)} onBlur={()=>void blur(key)} onChange={value=>change(key,value)}/>:
      <Input id={`${problem.id}-${key}`} value={String(fields[key].value??"")} disabled={!hydrated}
        onFocus={()=>void focus(key)} onBlur={()=>void blur(key)} onChange={event=>change(key,event.target.value||null)}/>}
    {status(key)}{conflict(key)}</div>;
  const landing=fields.CHARACTERISTIC_LANDING.value as {value?:{stars?:number}}|null;
  const highball=fields.CHARACTERISTIC_HIGHBALL.value as {value?:{heightMetres?:number}}|null;
  const tide=fields.CHARACTERISTIC_TIDE_DEPENDENT.value as {value?:{maximumUsableHeightMetres?:number;referenceStation?:string}}|null;
  return <Space direction="vertical" style={{width:"100%"}}>
    <Typography.Text type="secondary">{t("Each field is protected on this device before it is sent. Focus holds the field for 45 seconds.")}</Typography.Text>
    {scalar("PROBLEM_NAME")}{roped?<div className="collaboration-field"><span>{t("Grade")}</span>
      <Typography.Text>{roped.grade??t("Not recorded")}</Typography.Text>{roped.grade?<UnverifiedTag entry={roped.gradeVerification} subject={t("Grade")}/>:null}
      {roped.onEdit?<Button size="small" onClick={roped.onEdit}>{t("Edit grade, protection and pitches")}</Button>:
        <Typography.Text type="secondary">{t("Grades, protection and pitches are edited in the route editor.")}</Typography.Text>}</div>:!rating.editable?<div className="collaboration-field"><span>{t("Grade")}</span><Typography.Text>{rating.value??t("Not recorded")}</Typography.Text><Typography.Text type="secondary">{t("Grade is resolved from source evidence and community votes.")}</Typography.Text></div>:scalar("GRADE_VALUE")}{scalar("DESCRIPTION",true)}
    {!metadataOnly&&<><div className="collaboration-field"><span id={`line-color-${problem.id}`}>{t("Line color")}</span>
      <div role="group" aria-labelledby={`line-color-${problem.id}`} style={{display:"flex",gap:8,flexWrap:"wrap"}}
        onFocus={()=>void focus("LINE_COLOR")} onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget))void blur("LINE_COLOR");}}>
        {ROCKDEV_LINE_COLORS.map((color,index)=><Button key={color} disabled={!hydrated}
          data-line-color={color} aria-pressed={fields.LINE_COLOR.value===color}
          aria-label={`${t(["Blue","Red","Pink","Gold"][index]!)} ${color}`}
          title={`${t(["Blue","Red","Pink","Gold"][index]!)} ${color}`}
          onClick={()=>change("LINE_COLOR",color)} style={{width:44,height:44,padding:7,
            outline:fields.LINE_COLOR.value===color?"2px solid currentColor":undefined,outlineOffset:2}}>
          <span aria-hidden="true" style={{display:"block",width:26,height:26,background:color,boxShadow:"0 0 0 1px var(--rd-border)",borderRadius:"50%"}}/>
        </Button>)}
      </div>
      <Typography.Text type="secondary">{t("Changes the existing line without redrawing.")}</Typography.Text>
      {status("LINE_COLOR")}{conflict("LINE_COLOR")}
    </div>
    {!roped?<><div className="collaboration-field"><label>{t("Landing")}</label><Select allowClear disabled={!hydrated} value={landing?.value?.stars}
      options={[1,2,3].map(value=>({value,label:t("{value1} · {value2} of 3 stars", {value1: "★".repeat(value), value2: value})}))}
      onFocus={()=>void focus("CHARACTERISTIC_LANDING")} onBlur={()=>void blur("CHARACTERISTIC_LANDING")}
      onChange={value=>change("CHARACTERISTIC_LANDING",value?characteristic("LANDING",{stars:value}):null)}/>
      {status("CHARACTERISTIC_LANDING")}{conflict("CHARACTERISTIC_LANDING")}</div>
    <div className="collaboration-field"><Checkbox checked={highball!==null} disabled={!hydrated}
      onFocus={()=>void focus("CHARACTERISTIC_HIGHBALL")} onBlur={()=>void blur("CHARACTERISTIC_HIGHBALL")}
      onChange={event=>change("CHARACTERISTIC_HIGHBALL",event.target.checked?characteristic("HIGHBALL",{}):null)}>{t("Highball")}</Checkbox>
      {highball?<InputNumber aria-label={t("Known height in metres")} disabled={!hydrated} min={0.01} max={100} value={highball.value?.heightMetres??null}
        onFocus={()=>void focus("CHARACTERISTIC_HIGHBALL")} onBlur={()=>void blur("CHARACTERISTIC_HIGHBALL")}
        onChange={value=>change("CHARACTERISTIC_HIGHBALL",characteristic("HIGHBALL",value?{heightMetres:value}:{}))}/>:null}
      {status("CHARACTERISTIC_HIGHBALL")}{conflict("CHARACTERISTIC_HIGHBALL")}</div>
    <div className="collaboration-field"><Checkbox checked={tide!==null} disabled={!hydrated}
      onFocus={()=>void focus("CHARACTERISTIC_TIDE_DEPENDENT")} onBlur={()=>void blur("CHARACTERISTIC_TIDE_DEPENDENT")}
      onChange={event=>change("CHARACTERISTIC_TIDE_DEPENDENT",event.target.checked?characteristic("TIDE_DEPENDENT",{}):null)}>{t("Tide dependent")}</Checkbox>
      {tide?<Space><InputNumber aria-label={t("Maximum tide height in metres")} disabled={!hydrated} min={0.01} max={20}
        value={tide.value?.maximumUsableHeightMetres??null}
        onFocus={()=>void focus("CHARACTERISTIC_TIDE_DEPENDENT")} onBlur={()=>void blur("CHARACTERISTIC_TIDE_DEPENDENT")}
        onChange={value=>change("CHARACTERISTIC_TIDE_DEPENDENT",characteristic("TIDE_DEPENDENT",
          value?{maximumUsableHeightMetres:value,referenceStation:tide.value?.referenceStation??"Cascais",datum:"CHART_DATUM"}:{}))}/>
        <Input aria-label={t("Tide reference station")} disabled={!hydrated} value={tide.value?.referenceStation??""}
          onFocus={()=>void focus("CHARACTERISTIC_TIDE_DEPENDENT")} onBlur={()=>void blur("CHARACTERISTIC_TIDE_DEPENDENT")}
          onChange={event=>change("CHARACTERISTIC_TIDE_DEPENDENT",characteristic("TIDE_DEPENDENT",
            tide.value?.maximumUsableHeightMetres?{maximumUsableHeightMetres:tide.value.maximumUsableHeightMetres,
              referenceStation:event.target.value,datum:"CHART_DATUM"}:{}))}/></Space>:null}
      {status("CHARACTERISTIC_TIDE_DEPENDENT")}{conflict("CHARACTERISTIC_TIDE_DEPENDENT")}</div></>:null}
    <Tag color="blue">{t("Drawpile keeps its own drawing lease")}</Tag>
    </>}
  </Space>;
}
