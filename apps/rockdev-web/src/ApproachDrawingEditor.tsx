import {useLanguage} from './language.js';
import {useEffect,useRef,useState} from 'react';
import {Alert,Button,InputNumber,Segmented,Space,Typography} from 'antd';
import type {ApproachCoordinate,ApproachNetworkBindingSchema,ApproachSection,ApproachFollowSectionSchema,RockdevMapCatalog} from '@topomare/rockdev-contracts';
import type {z} from 'zod';
import {ApproachMap} from './ApproachMap.js';
import {ApproachNetworkClient} from './approach-network-client.js';
import {addApproachAnchor,approachDrawingHistory,commitApproachSection,completeApproachDrawing,dragFreeApproachVertex,
  redoApproachDrawing,undoApproachDrawing,changeApproachDrawing,type ApproachDrawingHistory} from './approach-drawing.js';
import {saveApproachSnapRadius} from './shared-access-api.js';

export function ApproachDrawingEditor({catalog,online,network,start,end,initialSections=[],initialRadius=25,initialHistory,onHistory,onRadiusSave,onSave}:{
  catalog?:RockdevMapCatalog;online:boolean;network:z.infer<typeof ApproachNetworkBindingSchema>|null;
  start:ApproachCoordinate;end?:ApproachCoordinate;initialSections?:ApproachSection[];initialRadius?:number;initialHistory?:ApproachDrawingHistory;
  onHistory?:(history:ApproachDrawingHistory)=>void;onSave:(sections:ApproachSection[])=>Promise<void>;
  onRadiusSave?:(radiusMetres:number)=>Promise<void>;
}){
  const {t,tm}=useLanguage();
  const [history,setHistory]=useState(()=>initialHistory??approachDrawingHistory(start,initialSections)),[mode,setMode]=useState<'FREE'|'FOLLOW'>('FREE');
  const [radius,setRadius]=useState(initialRadius),[candidate,setCandidate]=useState<z.infer<typeof ApproachFollowSectionSchema>>(),[busy,setBusy]=useState(false),[error,setError]=useState<string>();
  const client=useRef<ApproachNetworkClient|undefined>(undefined),abort=useRef<AbortController|undefined>(undefined),generation=useRef(0),mounted=useRef(true);
  const endpoints=useRef([{id:'start',name:'Exact parking or section start',coordinate:start},
    ...(end?[{id:'end',name:'Exact shared segment join',coordinate:end}]:[])]);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;abort.current?.abort();client.current?.dispose();};},[]);
  useEffect(()=>{onHistory?.(history);},[history,onHistory]);
  const invalidate=()=>{generation.current++;abort.current?.abort();setCandidate(undefined);setBusy(false);};
  const change=(action:(h:ApproachDrawingHistory)=>ApproachDrawingHistory)=>{
    try{const next=action(history);invalidate();setHistory(next);setError(undefined);}catch(e){setError(e instanceof Error?e.message:String(e));}
  };
  const preview=async()=>{
    if(!network){setError('Save network coverage for this area, or explicitly choose Free.');return;}
    invalidate();const current=++generation.current,controller=new AbortController();abort.current=controller;setBusy(true);setError(undefined);
    try{client.current??=new ApproachNetworkClient();const result=await client.current.snap(network,history.present.anchors,radius,controller.signal);
      if(mounted.current&&current===generation.current)setCandidate(result.section);
    }catch(e){if(mounted.current&&current===generation.current)setError(e instanceof Error?e.message:String(e));}
    finally{if(mounted.current&&current===generation.current)setBusy(false);}
  };
  const save=async()=>{setBusy(true);setError(undefined);
    try{await onSave(completeApproachDrawing(history.present,start,end));}
    catch(e){if(mounted.current)setError(e instanceof Error?e.message:String(e));}
    finally{if(mounted.current)setBusy(false);}
  };
  return <Space direction="vertical" className="approach-drawing-editor" style={{width:'100%'}}>
    {error?<Alert type="warning" showIcon message={tm(error)}/>:null}
    <Space wrap><Segmented value={mode} options={[{value:'FREE',label:t("Free")},{value:'FOLLOW',label:t("Follow paths/roads")}]}
      onChange={value=>{invalidate();setMode(value as typeof mode);}}/>
      <label>{t("Snap radius (metres) ")}<InputNumber aria-label={t("Snap radius in metres")} min={1} max={100} value={radius}
        onChange={value=>{if(value!==null){invalidate();setRadius(value);}}} onBlur={()=>{void (async()=>{
          if(online)await saveApproachSnapRadius(radius);await onRadiusSave?.(radius);
        })().catch(e=>setError(e instanceof Error?e.message:String(e)));}}/></label>
      <Button disabled={!history.past.length||busy} onClick={()=>change(undoApproachDrawing)}>{t("Undo")}</Button>
      <Button disabled={!history.future.length||busy} onClick={()=>change(redoApproachDrawing)}>{t("Redo")}</Button>
    </Space>
    <Typography.Text type="secondary">{t("Select anchors on the map. Preview Follow geometry, then commit each section. Free vertices can be dragged or moved with arrow keys.")}</Typography.Text>
    <ApproachMap {...(catalog?{catalog}:{})} online={online} center={start} drawing={history.present} readOnly={busy}
      {...(candidate?{candidate}:{})} free={mode==='FREE'} freeFinalEndpoint={!end} {...(mode==='FOLLOW'?{radiusMetres:radius}:{})} endpoints={endpoints.current}
      onPick={coordinate=>change(h=>addApproachAnchor(h,coordinate))}
      onDrag={(section,vertex,coordinate)=>change(h=>dragFreeApproachVertex(h,section,vertex,coordinate,!end))}/>
    <Space wrap>
      {end?<Button disabled={busy} onClick={()=>change(h=>addApproachAnchor(h,end))}>{t("Finish at exact shared join")}</Button>:null}
      {mode==='FOLLOW'?<Button disabled={history.present.anchors.length<2||!network} loading={busy} onClick={()=>void preview()}>{t("Preview Follow section")}</Button>:null}
      <Button disabled={busy||history.present.anchors.length<2||mode==='FOLLOW'&&!candidate}
        onClick={()=>{const shown=candidate;change(h=>commitApproachSection(h,mode,shown));}}>{t("Commit section")}</Button>
      <Button disabled={busy} onClick={()=>change(h=>changeApproachDrawing(h,draft=>{draft.sections=[];draft.anchors=[start];}))}>{t("Redraw this segment")}</Button>
      <Button type="primary" loading={busy} onClick={()=>void save()}>{t("Save complete path")}</Button>
    </Space>
    <Typography.Text type="secondary">{t("{value1} committed sections. Saved Follow geometry stays pinned to its source release.", {value1: history.present.sections.length})}</Typography.Text>
  </Space>;
}
