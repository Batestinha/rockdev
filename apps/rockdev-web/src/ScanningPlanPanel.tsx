import {useLanguage} from './language.js';
import {useEffect,useRef,useState,type ReactNode} from 'react';
import {z} from 'zod';
import {Alert,Button,Checkbox,Input,InputNumber,Popconfirm,Progress,Select,Space,Switch,Tag,Typography} from 'antd';
import {ScanningPlanSchema,RockdevGeoJsonAreaSchema,canonicalJson,type ScanningPlan,type ScanningPlanStatus,type ScanningStage,type RockdevGeoJsonArea,
  type ScanningCellPreviewSchema,type PriorityRule} from '@topomare/rockdev-contracts';
import {loadScanningPlan,loadScanningSeed,loadScanningCells,scanningRequest} from './scanning-plan-api.js';
import {ScanningConditionEditor,newScanningCondition} from './ScanningConditionEditor.js';
import {scanningQueueRows,moveManualQueueRow} from './scanning-plan-order.js';

type Cells=z.infer<typeof ScanningCellPreviewSchema>['cells'];
type Bounds={west:number;south:number;east:number;north:number};
export function ScanningPlanPanel({online,canAdmin,drawnArea,referencePoint,viewport,onDrawArea,onPickPoint,onPickOrigin,onPreviewMap,onOrigin,onLocate,onApplied,onStatus,refreshVersion=0,selectedCellCount=0,onEditManualBatch,onManualRemoved,editingManualId}:
  {online:boolean;canAdmin:boolean;drawnArea:RockdevGeoJsonArea|undefined;referencePoint:[number,number]|undefined;viewport:Bounds|undefined;
    onDrawArea:()=>void;onPickPoint:()=>void;onPickOrigin:()=>void;onPreviewMap:(cells:Cells)=>void;onOrigin:(point:[number,number])=>void;
    onLocate:(point:[number,number])=>void;onApplied:()=>void;onStatus:(status:ScanningPlanStatus)=>void;refreshVersion?:number;selectedCellCount?:number;
    onEditManualBatch?:(batch:ScanningPlanStatus['manualBatches'][number],status:ScanningPlanStatus)=>Promise<void>;
    onManualRemoved?:(id:string)=>void;editingManualId?:string}){
  const {t,dateLocale,tm}=useLanguage();
  const [status,setStatus]=useState<ScanningPlanStatus>(),[draft,setDraft]=useState<ScanningPlan>(),[preview,setPreview]=useState<number>();
  const [previewKey,setPreviewKey]=useState<string>(),[busy,setBusy]=useState(false),[error,setError]=useState<string>(),[notice,setNotice]=useState<string>();
  const [shownCells,setShownCells]=useState<Cells>([]);
  const [regions,setRegions]=useState<{id:string;name:string}[]>([]),[version,setVersion]=useState(0);
  const [expanded,setExpanded]=useState<Set<string>>(()=>new Set());
  const [settingsOpen,setSettingsOpen]=useState(false),[historyOpen,setHistoryOpen]=useState(false),[diagnosticsOpen,setDiagnosticsOpen]=useState(false);
  const toggle=(id:string)=>setExpanded(current=>{const next=new Set(current);if(next.has(id))next.delete(id);else next.add(id);return next;});
  const dirty=useRef(false),file=useRef<HTMLInputElement>(null),loadedSeed=useRef(false),openedLink=useRef<string|undefined>(undefined);
  useEffect(()=>{
    if(!online)return;const ac=new AbortController();let running=false;
    const refresh=async()=>{
      if(running||document.visibilityState==='hidden')return;running=true;
      try{
        const value=await loadScanningPlan(preview,ac.signal);if(ac.signal.aborted)return;setStatus(value);onStatus(value);
        if(!dirty.current&&value.preview){const plan=value.preview.plan;setDraft(current=>current&&canonicalJson(current)===canonicalJson(plan)?current:plan);}
        if(!value.preview&&!loadedSeed.current&&canAdmin){
          loadedSeed.current=true;
          try{const seed=await loadScanningSeed();if(!ac.signal.aborted)setDraft(seed);}catch(e){loadedSeed.current=false;throw e;}
        }
        if(canAdmin){const rs=await scanningRequest('/v5/rockdev/detector/priorities/regions',undefined,ac.signal);
          if(!ac.signal.aborted)setRegions(z.array(z.object({id:z.string().uuid(),name:z.string()})).parse(rs));}
      }catch(e){if(!ac.signal.aborted)setError(e instanceof Error?e.message:'Could not refresh the scanning plan');}
      finally{running=false;}
    };
    void refresh();const timer=setInterval(()=>void refresh(),15000),returned=()=>void refresh();
    document.addEventListener('visibilitychange',returned);return()=>{ac.abort();clearInterval(timer);document.removeEventListener('visibilitychange',returned);};
  },[online,canAdmin,preview,version,onStatus,refreshVersion]);
  useEffect(()=>{if(draft)onOrigin(draft.origin);},[draft,onOrigin]);
  useEffect(()=>{
    const id=new URLSearchParams(window.location.search).get('scanningStage');
    const batch=new URLSearchParams(window.location.search).get('manualRequest');
    const key=id??batch;if(!key||openedLink.current===key||!draft)return;
    const keys=new Set<string>();let stage=draft.stages.find(s=>s.id===id);
    while(stage&&!keys.has(stage.id)){keys.add(stage.id);stage=draft.stages.find(s=>s.id===stage?.parentId);}
    if(batch&&status?.manualBatches.some(b=>b.id===batch)){setHistoryOpen(true);keys.add(batch);}
    if(!keys.size)return;openedLink.current=key;setExpanded(current=>new Set([...current,...keys]));
    const timer=setTimeout(()=>document.getElementById(`${id?'scanning-stage':'scanning-manual'}-${key}`)?.scrollIntoView({block:'center'}),0);
    return()=>clearTimeout(timer);
  },[Boolean(draft),status?.manualBatches.length]);
  const change=(next:ScanningPlan)=>{
    if(next.manual.afterStageId&&!next.stages.some(s=>s.id===next.manual.afterStageId&&s.parentId===null)){
      const roots=draft?.stages.filter(s=>s.parentId===null)??[],index=roots.findIndex(s=>s.id===next.manual.afterStageId);
      const preceding=roots.slice(0,index).reverse().find(s=>next.stages.some(n=>n.id===s.id&&n.parentId===null));
      next={...next,manual:{...next.manual,afterStageId:preceding?.id??null}};
    }
    dirty.current=true;setDraft(next);setNotice(undefined);onPreviewMap([]);
  };
  const update=(stage:ScanningStage)=>draft&&change({...draft,stages:draft.stages.map(s=>s.id===stage.id?stage:s)});
  const action=async(work:()=>Promise<void>)=>{setBusy(true);setError(undefined);try{await work();}catch(e){setError(e instanceof Error&&e.name==='ZodError'?'Complete the stage conditions and choose valid boundaries before previewing.':e instanceof Error?e.message:'Could not update the scanning plan');}finally{setBusy(false);}};
  const move=(stage:ScanningStage,delta:number)=>{
    if(!draft)return;const siblings=draft.stages.filter(s=>s.parentId===stage.parentId),other=siblings[siblings.findIndex(s=>s.id===stage.id)+delta];if(!other)return;
    const stages=[...draft.stages],a=stages.findIndex(s=>s.id===stage.id),b=stages.findIndex(s=>s.id===other.id);[stages[a],stages[b]]=[stages[b]!,stages[a]!];change({...draft,stages});
  };
  const descendant=(id:string,parent:string):boolean=>{
    const seen=new Set<string>();let at=draft?.stages.find(s=>s.id===id);
    while(at?.parentId&&!seen.has(at.id)){seen.add(at.id);if(at.parentId===parent)return true;at=draft?.stages.find(s=>s.id===at!.parentId);}return false;
  };
  const add=(kind:'GROUP'|'STAGE')=>{if(!draft)return;change({...draft,stages:[...draft.stages,{
    id:crypto.randomUUID(),parentId:null,name:t(kind==='GROUP'?'New group':'New stage'),kind,enabled:true,pauseAfterCompletion:true,outward:false,rules:[],
    ...(kind==='STAGE'?{selector:{kind:'CONDITIONS' as const,match:'ALL' as const,conditions:[newScanningCondition('AREA')]}}:{}),
  }]});};
  const previewPlan=()=>action(async()=>{
    if(!draft||!status)return;const plan=ScanningPlanSchema.parse(draft);
    const result=z.object({revision:z.number().int().positive()}).parse(await scanningRequest('/v1/rockdev/scanning-plan/preview',{
      requestId:crypto.randomUUID(),expectedRevision:status.revision,plan,
    }));setPreview(result.revision);setPreviewKey(canonicalJson(plan));setNotice('Preview is compiling from the selected snapshots. Work continues under the applied revision.');
  });
  const apply=()=>action(async()=>{
    if(!status?.preview?.sha256||!preview||!draft)return;
    await scanningRequest('/v1/rockdev/scanning-plan/apply',{requestId:crypto.randomUUID(),expectedRevision:status.revision,
      previewRevision:preview,previewSha256:status.preview.sha256});
    dirty.current=false;setPreview(undefined);setPreviewKey(undefined);setVersion(v=>v+1);onApplied();setNotice('Scanning plan applied. Existing pauses and compatible completed work are preserved.');
  });
  const showCells=()=>action(async()=>{
    if(!status||!viewport)return;const revision=preview??status.revision;if(!revision)return;
    const result=await loadScanningCells(revision,viewport);onPreviewMap(result.cells);setShownCells(result.cells);
    setNotice(result.truncated?'Showing the first 200 cells in this view. Zoom in to inspect a smaller area.':'Showing stage ownership and urban/geology masks for this view.');
  });
  const importArea=async(selected:File)=>action(async()=>{
    if(selected.size>2*1024**2)throw Error('Choose a GeoJSON area smaller than 2 MB');
    const document:unknown=JSON.parse(await selected.text());
    const obj=z.object({type:z.string(),geometry:z.unknown().optional(),features:z.array(z.object({geometry:z.unknown()})).optional(),properties:z.record(z.unknown()).optional()}).passthrough().parse(document);
    const geometry=RockdevGeoJsonAreaSchema.parse(obj.type==='FeatureCollection'&&obj.features?.length===1?obj.features[0]!.geometry:obj.type==='Feature'?obj.geometry:document);
    const name=typeof obj.properties?.name==='string'?obj.properties.name:selected.name;
    await scanningRequest('/v5/rockdev/detector/priorities/regions',{name,source:`Imported boundary: ${selected.name}`,geometry});setVersion(v=>v+1);
    setNotice('Area imported. Choose it in an imported-area condition.');
  });
  const editorProps={boundaries:status?.diagnostics??[],regions,drawnArea,point:referencePoint,onDraw:onDrawArea,onPoint:onPickPoint};
  const queueRows=draft?scanningQueueRows(draft,status?.manualBatches??[]):[];
  const moveBatch=(id:string,delta:number)=>action(async()=>{
    if(!status||dirty.current)return;
    await scanningRequest('/v1/rockdev/scanning-plan/manual',{action:'REORDER',requestId:crypto.randomUUID(),expectedRevision:status.revision,
      expectedGeneration:status.manualOrderGeneration??0,order:moveManualQueueRow(queueRows,id,delta)});
    const next=await loadScanningPlan(preview);setStatus(next);onStatus(next);onApplied();
    setNotice('Manual order saved. The current job can finish; subsequent work follows this order.');
  });
  const renderBatch=(batch:ScanningPlanStatus['manualBatches'][number],history=false):ReactNode=>{
    const index=queueRows.findIndex(row=>row.kind==='manual'&&row.id===batch.id),label=t('Manual selection · {value1}',{value1:new Date(batch.createdAt).toLocaleTimeString(dateLocale)});
    return <article className="scanning-queue-row scanning-manual-row" id={`scanning-manual-${batch.id}`} key={batch.id} aria-label={label}>
      <div className="scanning-row-heading"><Button type="text" className="scanning-row-title" aria-expanded={expanded.has(batch.id)} onClick={()=>toggle(batch.id)}>{expanded.has(batch.id)?'▾':'▸'} {label}</Button>
        {!history&&canAdmin?<Space size={2}><Button size="small" aria-label={t('Move {value1} up',{value1:label})} disabled={!online||busy||dirty.current||index===0} onClick={()=>void moveBatch(batch.id,-1)}>↑</Button>
          <Button size="small" aria-label={t('Move {value1} down',{value1:label})} disabled={!online||busy||dirty.current||index===queueRows.length-1} onClick={()=>void moveBatch(batch.id,1)}>↓</Button></Space>:null}</div>
      <small>{t('{value1} cells · {value2} scanned · {value3} unavailable',{value1:batch.total,value2:batch.scanned,value3:batch.unavailable})}
        {batch.withdrawnAt?` · ${t(batch.replacementRequestId?'Replaced by edited selection':'Removed')}`:batch.blocked?` · ${t('Needs attention')}`:batch.completedAt?` · ${t(batch.scanned===0&&batch.unavailable===batch.total?'No usable source data':'Finished')}`:` · ${t('Open')}`}</small>
      {expanded.has(batch.id)?<div className="scanning-row-details">
        {canAdmin&&!batch.withdrawnAt?<Space wrap>
          {onEditManualBatch?<Button size="small" disabled={!online||busy||dirty.current} onClick={()=>void action(async()=>{if(status)await onEditManualBatch(batch,status);})}>{t('Edit cells')}</Button>:null}
          <Popconfirm title={t('Remove this manual selection?')} description={t('Completed scans are kept. Automatic coverage and work already running are not cancelled.')}
            okText={t('Remove selection')} cancelText={t('Cancel')} onConfirm={()=>action(async()=>{
              if(!status)return;
              await scanningRequest('/v1/rockdev/scanning-plan/manual',{action:'REMOVE',requestId:crypto.randomUUID(),manualRequestId:batch.id,
                expectedRevision:status.revision,expectedGeneration:status.manualOrderGeneration??0});
              const next=await loadScanningPlan(preview);setStatus(next);onStatus(next);onApplied();onManualRemoved?.(batch.id);
              setNotice('Manual priority removed. Completed work and selection history are preserved.');
            })}>
            <Button size="small" danger disabled={!online||busy||dirty.current}>{t('Remove selection')}</Button>
          </Popconfirm>
        </Space>:null}
        <p>{batch.withdrawnAt?t('This request is retained as history and no longer adds manual priority.'):t(batch.pauseAfterCompletion?'Pauses on completion':'Continues on completion')}</p>
        {batch.unavailable?<Alert type="warning" message={t('{value1} cells have no usable LiDAR source data. They were not scanned.',{value1:batch.unavailable})}/>:null}
        {batch.cells?.map(cell=><div key={`${cell.x}:${cell.y}`}>{t('Cell {value1}, {value2}',{value1:cell.x,value2:cell.y})} · {t(cell.reason==='MANUAL_SELECTION_WITHDRAWN'?'Priority withdrawn':cell.state==='UNAVAILABLE'?'No usable source data':cell.state==='SCANNED'?'Scanned':cell.state==='SKIPPED'?'Skipped':cell.state==='BLOCKED'?'Needs attention':'Queued')}</div>)}</div>:null}
    </article>;
  };
  const renderStage=(stage:ScanningStage,depth=0):ReactNode=>{
    const progress=status?.stages.find(s=>s.id===stage.id);
    const updateRules=(rules:PriorityRule[])=>update({...stage,rules});
    const siblings=draft?.stages.filter(s=>s.parentId===stage.parentId)??[],index=siblings.findIndex(s=>s.id===stage.id);
    return <article className="scanning-queue-row" id={`scanning-stage-${stage.id}`} key={stage.id}>
      <div className="scanning-row-heading"><Button type="text" className="scanning-row-title" aria-label={t('Details for {value1}',{value1:stage.name})} aria-expanded={expanded.has(stage.id)} onClick={()=>toggle(stage.id)}>{expanded.has(stage.id)?'▾':'▸'} {stage.name}</Button>
        {canAdmin?<Space size={2}><Button size="small" aria-label={t('Move {value1} up',{value1:stage.name})} disabled={index===0} onClick={()=>move(stage,-1)}>↑</Button>
          <Button size="small" aria-label={t('Move {value1} down',{value1:stage.name})} disabled={index===siblings.length-1} onClick={()=>move(stage,1)}>↓</Button></Space>:null}</div>
      <small>{!stage.enabled?t('Disabled'):progress?`${t(progress.state.toLowerCase())} · ${progress.resolved} / ${progress.total}`:t(stage.kind==='GROUP'?'Group':'Stage')}
        {progress?.blocked?` · ${progress.blocked} ${t('blocked')}`:''}{progress?.unavailable?` · ${progress.unavailable} ${t('unavailable')}`:''}</small>
      {expanded.has(stage.id)?<div className="scanning-row-details">
      {canAdmin?<>
      <Space wrap><Input aria-label={t("Stage name")} value={stage.name} maxLength={120} onChange={e=>update({...stage,name:e.target.value})} disabled={!canAdmin}/>
        <Tag>{stage.kind==='GROUP' ? t("Group") : progress ? t(progress.state.toLowerCase()) : t('Stage')}</Tag>
        {canAdmin?<><Switch aria-label={t("Enable {value1}", {value1: stage.name})} checked={stage.enabled} onChange={enabled=>update({...stage,enabled})}/>
          <Button danger onClick={()=>draft&&change({...draft,stages:draft.stages.filter(s=>s.id!==stage.id).map(s=>s.parentId===stage.id?{...s,parentId:stage.parentId}:s)})}>{t("Remove")}</Button></>:null}</Space>
      </>:null}
      {progress?<><Progress percent={progress.total?Math.round(progress.resolved/progress.total*100):progress.state==='COMPLETED'?100:0} size="small"/>
        <p>{t("{value1} / {value2} resolved · {value3} skipped · {value4} unavailable · {value5} blocked", {value1: progress.resolved, value2: progress.total, value3: progress.skipped, value4: progress.unavailable, value5: progress.blocked})}</p>
        {progress.unresolved?<Alert type="warning" message={t("{value1} cells have unresolved stage inputs. Correct the inputs and apply a new preview to complete this stage.", {value1: progress.unresolved})}/>:null}
        <p>{t("{value1} partly masked · {value2} km² excluded", {value1: progress.partial, value2: (progress.excludedSquareMetres/1e6).toFixed(2)})}</p></>:null}
      {canAdmin?<><Space wrap><label>{t("Group ")}<Select aria-label={t("Group for {value1}", {value1: stage.name})} value={stage.parentId??''}
        options={[{value:'',label:t("Top level")},...(draft?.stages??[]).filter(s=>s.kind==='GROUP'&&s.id!==stage.id&&!descendant(s.id,stage.id)).map(s=>({value:s.id,label:s.name}))]}
        onChange={id=>update({...stage,parentId:id||null})}/></label>
        <Checkbox checked={stage.pauseAfterCompletion} onChange={e=>update({...stage,pauseAfterCompletion:e.target.checked})}>{t("Pause after completion")}</Checkbox>
        <Checkbox checked={stage.outward} onChange={e=>update({...stage,outward:e.target.checked})}>{t("Outward distance bands")}</Checkbox></Space>
        {stage.kind==='STAGE'&&stage.selector?<><Select aria-label={t("Stage selection")} value={stage.selector.kind} options={[{value:'CONDITIONS',label:t("Matching cells")},{value:'REMAINING',label:t("Remaining mainland cells")}]}
          onChange={kind=>update({...stage,selector:kind==='REMAINING'?{kind}:{kind,match:'ALL',conditions:[newScanningCondition('AREA')]}})}/>
          {stage.selector.kind==='CONDITIONS'?<><Select aria-label={t("Stage condition matching")} value={stage.selector.match} options={[{value:'ALL',label:t("All conditions")},{value:'ANY',label:t("Any condition")}]}
            onChange={match=>stage.selector?.kind==='CONDITIONS'&&update({...stage,selector:{...stage.selector,match}})}/>
            {stage.selector.conditions.map((condition,index)=><div key={index}><ScanningConditionEditor {...editorProps} value={condition} onChange={value=>{
              if(stage.selector?.kind==='CONDITIONS')update({...stage,selector:{...stage.selector,conditions:stage.selector.conditions.map((c,i)=>i===index?value:c)}});
            }}/><Button disabled={stage.selector?.kind==='CONDITIONS'&&stage.selector.conditions.length===1} onClick={()=>{
              if(stage.selector?.kind==='CONDITIONS')update({...stage,selector:{...stage.selector,conditions:stage.selector.conditions.filter((_,i)=>i!==index)}});
            }}>{t("Remove condition")}</Button></div>)}
            <Button disabled={stage.selector.conditions.length>=16} onClick={()=>stage.selector?.kind==='CONDITIONS'&&update({...stage,selector:{...stage.selector,conditions:[...stage.selector.conditions,newScanningCondition('AREA')]}})}>{t("Add condition")}</Button>
          </>:null}
          <details><summary>{t("Priority adjustments within this stage ({value1})", {value1: stage.rules.length})}</summary>
            {stage.rules.map((rule,ri)=><div className="priority-rule" key={rule.id}><Space wrap>
              <Input aria-label={t("Rule name")} value={rule.name} onChange={e=>updateRules(stage.rules.map((r,i)=>i===ri?{...r,name:e.target.value}:r))}/>
              <Switch aria-label={t("Enable rule")} checked={rule.enabled} onChange={enabled=>updateRules(stage.rules.map((r,i)=>i===ri?{...r,enabled}:r))}/>
              <InputNumber aria-label={t("Priority adjustment")} min={-100} max={100} value={rule.adjustment} onChange={n=>updateRules(stage.rules.map((r,i)=>i===ri?{...r,adjustment:n??0}:r))}/>
              <Select aria-label={t("Rule matching")} value={rule.match} options={[{value:'ALL',label:t("All conditions")},{value:'ANY',label:t("Any condition")}]} onChange={match=>updateRules(stage.rules.map((r,i)=>i===ri?{...r,match}:r))}/>
              <Button danger onClick={()=>updateRules(stage.rules.filter((_,i)=>i!==ri))}>{t("Remove rule")}</Button></Space>
              {rule.conditions.map((condition,ci)=><div key={ci}><ScanningConditionEditor {...editorProps} allowBoundary={false} value={condition} onChange={value=>{
                if(value.kind!=='BOUNDARY')updateRules(stage.rules.map((r,i)=>i===ri?{...r,conditions:r.conditions.map((c,j)=>j===ci?value:c)}:r));
              }}/><Button disabled={rule.conditions.length===1} onClick={()=>updateRules(stage.rules.map((r,i)=>i===ri?{...r,conditions:r.conditions.filter((_,j)=>j!==ci)}:r))}>{t("Remove condition")}</Button></div>)}
              <Button disabled={rule.conditions.length>=8} onClick={()=>updateRules(stage.rules.map((r,i)=>i===ri?{...r,conditions:[...r.conditions,{kind:'DATA_READY',value:true}]}:r))}>{t("Add rule condition")}</Button>
            </div>)}
            <Button disabled={stage.rules.length>=24} onClick={()=>updateRules([...stage.rules,{id:crypto.randomUUID(),name:t('New rule'),enabled:true,adjustment:10,match:'ALL',conditions:[{kind:'DATA_READY',value:true}]}])}>{t("Add priority adjustment")}</Button>
          </details></>:null}</>:null}
      {draft?.stages.filter(s=>s.parentId===stage.id).map(child=>renderStage(child,depth+1))}
      </div>:null}
    </article>;
  };
  return <section className="discovery-progress-card priority-rules" aria-label={t("Scanning plan")}>
    <Typography.Title level={4}>{t("Scanning plan")}</Typography.Title>
    {error?<Alert type="error" message={tm(error)}/>:null}{notice?<Alert type="info" message={tm(notice)}/>:null}
    {status?.paused?<Alert type="warning" message={t("Automatic progression is paused. Manual batches can run when their queue position is reached.")}
      action={canAdmin?<Button disabled={!online||busy} onClick={()=>void action(async()=>{
        await scanningRequest('/v1/rockdev/scanning-plan/resume',{requestId:crypto.randomUUID(),expectedGeneration:status.pauseGeneration});setVersion(v=>v+1);onApplied();
      })}>{t("Resume progression")}</Button>:null}/>:null}
    <small>{t('Runs from top to bottom. Expand a row to edit its rules.')}</small>
    {selectedCellCount>0?<Alert type="info" message={t(editingManualId?'{value1} cells selected. Save changes above to update the existing batch.':'{value1} cells selected. Confirm with Prioritise above to add them to this queue.',{value1:selectedCellCount})}/>:null}
    {draft?<>
      <div className="scanning-ordered-queue">{queueRows.map(row=>row.kind==='stage'?renderStage(draft.stages.find(s=>s.id===row.id)!):renderBatch(status!.manualBatches.find(b=>b.id===row.id)!))}</div>
      {status?.manualBatches.some(b=>b.completedAt)?<details open={historyOpen} onToggle={e=>setHistoryOpen(e.currentTarget.open)}><summary>{t('Recent manual selections ({value1})',{value1:status.manualBatches.filter(b=>b.completedAt).length})}</summary>
        {historyOpen?status.manualBatches.filter(b=>b.completedAt).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).map(b=>renderBatch(b,true)):null}</details>:null}
      {status?.manualBatches.some(b=>b.completedAt&&b.unavailable===b.total)?<small role="status">{t('Some manual selections had no usable source data. See recent selections for details.')}</small>:null}
      {canAdmin?<details open={settingsOpen} onToggle={e=>setSettingsOpen(e.currentTarget.open)}><summary>{t('Plan settings')}</summary>{settingsOpen?<div className="scanning-row-details">
      <label>{t('Default position for new selections')}<Select aria-label={t('Default position for new selections')} value={draft.manual.afterStageId??''}
        options={[{value:'',label:t('First')},...draft.stages.filter(s=>s.parentId===null).map(s=>({value:s.id,label:t('After {value1}',{value1:s.name})}))]}
        onChange={id=>change({...draft,manual:{...draft.manual,afterStageId:id||null}})}/></label>
      <Checkbox checked={draft.manual.pauseAfterCompletion} onChange={e=>change({...draft,manual:{...draft.manual,pauseAfterCompletion:e.target.checked}})}>{t('Pause after each batch by default')}</Checkbox>
      <Space wrap><label>{t("Band width (m) ")}<InputNumber min={512} max={100000} value={draft.bandMetres} onChange={n=>change({...draft,bandMetres:n??8000})}/></label>
        <label>{t("Center latitude ")}<InputNumber min={-85} max={85} value={draft.origin[1]} onChange={n=>n!==null&&change({...draft,origin:[draft.origin[0],n]})}/></label>
        <label>{t("Center longitude ")}<InputNumber min={-180} max={180} value={draft.origin[0]} onChange={n=>n!==null&&change({...draft,origin:[n,draft.origin[1]]})}/></label>
        <Button onClick={onPickOrigin}>{t("Pick center on map")}</Button><Button disabled={!referencePoint} onClick={()=>referencePoint&&change({...draft,origin:referencePoint})}>{t("Use picked center")}</Button>
        <Button onClick={()=>onLocate(draft.origin)}>{t("Locate center")}</Button>
      </Space>
      <small>{t("The initial center is calculated from the official park geometry in Portugal’s projected coordinate system.")}</small>
      <Typography.Text>{t("Scanner: DGT LiDAR point clouds")}</Typography.Text>
      <Typography.Text type="secondary">{t('Detector readiness and field qualification are shown in the Discovery overview.')}</Typography.Text>
      <Space wrap><Button disabled={draft.stages.length>=48} onClick={()=>add('STAGE')}>{t("Add stage")}</Button><Button disabled={draft.stages.length>=48} onClick={()=>add('GROUP')}>{t("Add group")}</Button>
        <Button onClick={()=>file.current?.click()}>{t("Import GeoJSON area")}</Button><input ref={file} type="file" accept=".geojson,.json" hidden onChange={e=>{const selected=e.target.files?.[0];if(selected)void importArea(selected);e.target.value='';}}/>
      </Space></div>:null}</details>:null}
      {(dirty.current||!status?.revision)&&canAdmin?<Space direction="vertical"><small>{t('Plan edits are not applied yet. Preview and apply them before reordering manual batches.')}</small>
        <Button type="primary" disabled={!online||busy} loading={busy} onClick={()=>void previewPlan()}>{t("Preview plan")}</Button></Space>:null}
    </>:null}
    {status?.preview&&preview?<article aria-label={t("Scanning plan preview")}><Progress percent={status.preview.total?Math.floor(status.preview.evaluated/status.preview.total*100):0}/>
      <p>{t("{value1} assigned · {value2} overlaps · {value3} unresolved · {value4} uncovered", {value1: status.preview.assigned, value2: status.preview.overlaps, value3: status.preview.unresolved, value4: status.preview.evaluated-status.preview.assigned})}</p>
      <p>{t("{value1} partly masked · {value2} fully excluded · {value3} km² excluded", {value1: status.preview.partial, value2: status.preview.fullyExcluded, value3: (status.preview.excludedSquareMetres/1e6).toFixed(2)})}</p>
      <small>{t("Overlaps belong to the first matching enabled leaf. Unknown earlier selections leave cells unassigned. Counts use the frozen snapshots.")}</small>
      {status.preview.failure?<Alert type="error" message={tm(status.preview.failure)}/>:null}
      <Space wrap><Button disabled={!viewport||busy} onClick={()=>void showCells()}>{t("Preview cells and masks in map view")}</Button>
        {canAdmin?<Button type="primary" disabled={!online||busy||!preview||status.preview.state!=='READY'||canonicalJson(draft)!==previewKey} onClick={()=>void apply()}>{t("Apply this preview")}</Button>:null}</Space>
    </article>:null}
    {shownCells.length?<details><summary>{t("Cell ownership and mask evidence")}</summary>{shownCells.map(cell=><div key={cell.x+':'+cell.y}>
      <Button size="small" onClick={()=>onLocate(cell.center)}>{t("Cell {value1}, {value2}", {value1: cell.x, value2: cell.y})}</Button> · {status?.stages.find(s=>s.id===cell.stageId)?.name??t('Unassigned')}{t(" · band ")}{cell.band}
      {cell.mask.components.filter(c=>c.coreSquareMetres>0).map(c=><p key={c.kind}>{t("{value1}: {value2} m² · sources {value3}", {value1: c.kind==='URBAN' ? t("Urban footprint") : t("Unsuitable geology interior"), value2: Math.round(c.coreSquareMetres), value3: c.sourceIds.join(', ')})}</p>)}
      {cell.mask.diagnostics.length?<p>{cell.mask.diagnostics.join(' · ')}</p>:null}{cell.unknown.length?<p>{t("Unresolved selection or priority conditions: {value1}", {value1: cell.unknown.length})}</p>:null}
    </div>)}</details>:null}
    <details open={diagnosticsOpen} onToggle={e=>setDiagnosticsOpen(e.currentTarget.open)}><summary>{t("Boundary source diagnostics")}</summary>{diagnosticsOpen?status?.diagnostics.map(s=><p key={s.id}><a href={s.sourceUrl} target="_blank" rel="noreferrer">{s.dataset}</a> · {t(s.status.toLowerCase())} · {s.importedFeatures}{s.expectedFeatures===null?'':` / ${s.expectedFeatures}`}{t(" features · ")}{s.required ? t("Required") : t("Omitted")}{s.reason?` · ${tm(s.reason)}`:''}</p>):null}</details>
  </section>;
}
