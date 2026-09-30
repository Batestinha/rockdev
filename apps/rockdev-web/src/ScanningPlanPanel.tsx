import {useEffect,useRef,useState,type ReactNode} from 'react';
import {z} from 'zod';
import {Alert,Button,Checkbox,Input,InputNumber,Progress,Select,Space,Switch,Tag,Typography} from 'antd';
import {ScanningPlanSchema,RockdevGeoJsonAreaSchema,canonicalJson,type ScanningPlan,type ScanningPlanStatus,type ScanningStage,type RockdevGeoJsonArea,
  type ScanningCellPreviewSchema,type PriorityRule} from '@topomare/rockdev-contracts';
import {loadScanningPlan,loadScanningSeed,loadScanningCells,scanningRequest} from './scanning-plan-api.js';
import {ScanningConditionEditor,newScanningCondition} from './ScanningConditionEditor.js';

type Cells=z.infer<typeof ScanningCellPreviewSchema>['cells'];
type Bounds={west:number;south:number;east:number;north:number};
export function ScanningPlanPanel({online,canAdmin,drawnArea,referencePoint,viewport,onDrawArea,onPickPoint,onPickOrigin,onPreviewMap,onOrigin,onLocate,onApplied,onStatus}:
  {online:boolean;canAdmin:boolean;drawnArea:RockdevGeoJsonArea|undefined;referencePoint:[number,number]|undefined;viewport:Bounds|undefined;
    onDrawArea:()=>void;onPickPoint:()=>void;onPickOrigin:()=>void;onPreviewMap:(cells:Cells)=>void;onOrigin:(point:[number,number])=>void;
    onLocate:(point:[number,number])=>void;onApplied:()=>void;onStatus:(status:ScanningPlanStatus)=>void}){
  const [status,setStatus]=useState<ScanningPlanStatus>(),[draft,setDraft]=useState<ScanningPlan>(),[preview,setPreview]=useState<number>();
  const [previewKey,setPreviewKey]=useState<string>(),[busy,setBusy]=useState(false),[error,setError]=useState<string>(),[notice,setNotice]=useState<string>();
  const [shownCells,setShownCells]=useState<Cells>([]);
  const [regions,setRegions]=useState<{id:string;name:string}[]>([]),[version,setVersion]=useState(0);
  const dirty=useRef(false),file=useRef<HTMLInputElement>(null),loadedSeed=useRef(false);
  useEffect(()=>{
    if(!online)return;const ac=new AbortController();let running=false;
    const refresh=async()=>{
      if(running||document.visibilityState==='hidden')return;running=true;
      try{
        const value=await loadScanningPlan(preview,ac.signal);if(ac.signal.aborted)return;setStatus(value);onStatus(value);
        if(!dirty.current&&value.preview)setDraft(value.preview.plan);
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
  },[online,canAdmin,preview,version,onStatus]);
  useEffect(()=>{if(draft)onOrigin(draft.origin);},[draft,onOrigin]);
  useEffect(()=>{
    const id=new URLSearchParams(window.location.search).get('scanningStage');
    if(id&&draft?.stages.some(s=>s.id===id))document.getElementById(`scanning-stage-${id}`)?.scrollIntoView({block:'center'});
    const batch=new URLSearchParams(window.location.search).get('manualRequest');
    if(batch)document.getElementById(`scanning-manual-${batch}`)?.scrollIntoView({block:'center'});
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
  const rootOrder: (string|null)[]=draft?draft.stages.filter(s=>s.parentId===null).map(s=>s.id):[];
  rootOrder.splice(draft?.manual.afterStageId?rootOrder.indexOf(draft.manual.afterStageId)+1:0,0,null);
  const moveRoot=(id:string|null,delta:number)=>{
    if(!draft)return;const order=[...rootOrder],index=order.indexOf(id),target=index+delta;
    if(index<0||target<0||target>=order.length)return;
    [order[index],order[target]]=[order[target]!,order[index]!];
    const roots=order.filter((id):id is string=>id!==null).map(id=>draft.stages.find(s=>s.id===id)!);
    let at=0;change({...draft,manual:{...draft.manual,afterStageId:order[order.indexOf(null)-1]??null},
      stages:draft.stages.map(s=>s.parentId===null?roots[at++]!:s)});
  };
  const move=(stage:ScanningStage,delta:number)=>{
    if(stage.parentId===null)return moveRoot(stage.id,delta);
    if(!draft)return;const siblings=draft.stages.filter(s=>s.parentId===stage.parentId),other=siblings[siblings.findIndex(s=>s.id===stage.id)+delta];if(!other)return;
    const stages=[...draft.stages],a=stages.findIndex(s=>s.id===stage.id),b=stages.findIndex(s=>s.id===other.id);[stages[a],stages[b]]=[stages[b]!,stages[a]!];change({...draft,stages});
  };
  const descendant=(id:string,parent:string):boolean=>{
    const seen=new Set<string>();let at=draft?.stages.find(s=>s.id===id);
    while(at?.parentId&&!seen.has(at.id)){seen.add(at.id);if(at.parentId===parent)return true;at=draft?.stages.find(s=>s.id===at!.parentId);}return false;
  };
  const add=(kind:'GROUP'|'STAGE')=>{if(!draft)return;change({...draft,stages:[...draft.stages,{
    id:crypto.randomUUID(),parentId:null,name:kind==='GROUP'?'New group':'New stage',kind,enabled:true,pauseAfterCompletion:true,outward:false,rules:[],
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
  const manualRow=()=>draft?<article className="priority-rule" key="manual" aria-label="Explicit manual selections">
    <strong>Explicit manual selections</strong>
    {canAdmin?<Space wrap>
      <Button aria-label="Move explicit manual selections up" disabled={rootOrder.indexOf(null)===0} onClick={()=>moveRoot(null,-1)}>↑</Button>
      <Button aria-label="Move explicit manual selections down" disabled={rootOrder.indexOf(null)===rootOrder.length-1} onClick={()=>moveRoot(null,1)}>↓</Button>
      <Checkbox checked={draft.manual.pauseAfterCompletion} onChange={e=>change({...draft,manual:{...draft.manual,pauseAfterCompletion:e.target.checked}})}>Pause after each batch by default</Checkbox>
    </Space>:null}
  </article>:null;
  const render=(parent:string|null,depth=0):ReactNode=>(parent===null?rootOrder.map(id=>id===null?null:draft?.stages.find(s=>s.id===id)):draft?.stages.filter(s=>s.parentId===parent))?.map(stage=>{
    if(!stage)return manualRow();
    const progress=status?.stages.find(s=>s.id===stage.id);
    const updateRules=(rules:PriorityRule[])=>update({...stage,rules});
    return <article className="priority-rule" id={`scanning-stage-${stage.id}`} key={stage.id} style={{marginLeft:depth*12}}>
      <Space wrap><Input aria-label="Stage name" value={stage.name} maxLength={120} onChange={e=>update({...stage,name:e.target.value})} disabled={!canAdmin}/>
        <Tag>{stage.kind==='GROUP'?'Group':progress?.state.toLowerCase()??'Stage'}</Tag>
        {canAdmin?<><Switch aria-label={`Enable ${stage.name}`} checked={stage.enabled} onChange={enabled=>update({...stage,enabled})}/>
          <Button aria-label={`Move ${stage.name} up`} onClick={()=>move(stage,-1)}>↑</Button><Button aria-label={`Move ${stage.name} down`} onClick={()=>move(stage,1)}>↓</Button>
          <Button danger onClick={()=>draft&&change({...draft,stages:draft.stages.filter(s=>s.id!==stage.id).map(s=>s.parentId===stage.id?{...s,parentId:stage.parentId}:s)})}>Remove</Button></>:null}</Space>
      {progress?<><Progress percent={progress.total?Math.round(progress.resolved/progress.total*100):progress.state==='COMPLETED'?100:0} size="small"/>
        <p>{progress.resolved} / {progress.total} resolved · {progress.skipped} skipped · {progress.unavailable} unavailable · {progress.blocked} blocked</p>
        {progress.unresolved?<Alert type="warning" message={`${progress.unresolved} cells have unresolved stage inputs. Correct the inputs and apply a new preview to complete this stage.`}/>:null}
        <p>{progress.partial} partly masked · {(progress.excludedSquareMetres/1e6).toFixed(2)} km² excluded</p></>:null}
      {canAdmin?<><Space wrap><label>Group <Select aria-label={`Group for ${stage.name}`} value={stage.parentId??''}
        options={[{value:'',label:'Top level'},...(draft?.stages??[]).filter(s=>s.kind==='GROUP'&&s.id!==stage.id&&!descendant(s.id,stage.id)).map(s=>({value:s.id,label:s.name}))]}
        onChange={id=>update({...stage,parentId:id||null})}/></label>
        <Checkbox checked={stage.pauseAfterCompletion} onChange={e=>update({...stage,pauseAfterCompletion:e.target.checked})}>Pause after completion</Checkbox>
        <Checkbox checked={stage.outward} onChange={e=>update({...stage,outward:e.target.checked})}>Outward distance bands</Checkbox></Space>
        {stage.kind==='STAGE'&&stage.selector?<><Select aria-label="Stage selection" value={stage.selector.kind} options={[{value:'CONDITIONS',label:'Matching cells'},{value:'REMAINING',label:'Remaining mainland cells'}]}
          onChange={kind=>update({...stage,selector:kind==='REMAINING'?{kind}:{kind,match:'ALL',conditions:[newScanningCondition('AREA')]}})}/>
          {stage.selector.kind==='CONDITIONS'?<><Select aria-label="Stage condition matching" value={stage.selector.match} options={[{value:'ALL',label:'All conditions'},{value:'ANY',label:'Any condition'}]}
            onChange={match=>stage.selector?.kind==='CONDITIONS'&&update({...stage,selector:{...stage.selector,match}})}/>
            {stage.selector.conditions.map((condition,index)=><div key={index}><ScanningConditionEditor {...editorProps} value={condition} onChange={value=>{
              if(stage.selector?.kind==='CONDITIONS')update({...stage,selector:{...stage.selector,conditions:stage.selector.conditions.map((c,i)=>i===index?value:c)}});
            }}/><Button disabled={stage.selector?.kind==='CONDITIONS'&&stage.selector.conditions.length===1} onClick={()=>{
              if(stage.selector?.kind==='CONDITIONS')update({...stage,selector:{...stage.selector,conditions:stage.selector.conditions.filter((_,i)=>i!==index)}});
            }}>Remove condition</Button></div>)}
            <Button disabled={stage.selector.conditions.length>=16} onClick={()=>stage.selector?.kind==='CONDITIONS'&&update({...stage,selector:{...stage.selector,conditions:[...stage.selector.conditions,newScanningCondition('AREA')]}})}>Add condition</Button>
          </>:null}
          <details><summary>Priority adjustments within this stage ({stage.rules.length})</summary>
            {stage.rules.map((rule,ri)=><div className="priority-rule" key={rule.id}><Space wrap>
              <Input aria-label="Rule name" value={rule.name} onChange={e=>updateRules(stage.rules.map((r,i)=>i===ri?{...r,name:e.target.value}:r))}/>
              <Switch aria-label="Enable rule" checked={rule.enabled} onChange={enabled=>updateRules(stage.rules.map((r,i)=>i===ri?{...r,enabled}:r))}/>
              <InputNumber aria-label="Priority adjustment" min={-100} max={100} value={rule.adjustment} onChange={n=>updateRules(stage.rules.map((r,i)=>i===ri?{...r,adjustment:n??0}:r))}/>
              <Select aria-label="Rule matching" value={rule.match} options={[{value:'ALL',label:'All conditions'},{value:'ANY',label:'Any condition'}]} onChange={match=>updateRules(stage.rules.map((r,i)=>i===ri?{...r,match}:r))}/>
              <Button danger onClick={()=>updateRules(stage.rules.filter((_,i)=>i!==ri))}>Remove rule</Button></Space>
              {rule.conditions.map((condition,ci)=><div key={ci}><ScanningConditionEditor {...editorProps} allowBoundary={false} value={condition} onChange={value=>{
                if(value.kind!=='BOUNDARY')updateRules(stage.rules.map((r,i)=>i===ri?{...r,conditions:r.conditions.map((c,j)=>j===ci?value:c)}:r));
              }}/><Button disabled={rule.conditions.length===1} onClick={()=>updateRules(stage.rules.map((r,i)=>i===ri?{...r,conditions:r.conditions.filter((_,j)=>j!==ci)}:r))}>Remove condition</Button></div>)}
              <Button disabled={rule.conditions.length>=8} onClick={()=>updateRules(stage.rules.map((r,i)=>i===ri?{...r,conditions:[...r.conditions,{kind:'DATA_READY',value:true}]}:r))}>Add rule condition</Button>
            </div>)}
            <Button disabled={stage.rules.length>=24} onClick={()=>updateRules([...stage.rules,{id:crypto.randomUUID(),name:'New rule',enabled:true,adjustment:10,match:'ALL',conditions:[{kind:'DATA_READY',value:true}]}])}>Add priority adjustment</Button>
          </details></>:null}</>:null}
      {render(stage.id,depth+1)}
    </article>;
  });
  return <section className="discovery-progress-card priority-rules" aria-label="Scanning plan">
    <Typography.Title level={4}>Scanning plan</Typography.Title>
    {error?<Alert type="error" message={error}/>:null}{notice?<Alert type="info" message={notice}/>:null}
    {status?.paused?<Alert type="warning" message="Automatic progression is paused. Manual batches can run when their queue position is reached."
      action={canAdmin?<Button disabled={!online||busy} onClick={()=>void action(async()=>{
        await scanningRequest('/v1/rockdev/scanning-plan/resume',{requestId:crypto.randomUUID(),expectedGeneration:status.pauseGeneration});setVersion(v=>v+1);onApplied();
      })}>Resume progression</Button>:null}/>:null}
    <p>Scanning follows the order below. Manual selections start first by default and can move between stages and groups. Each stage finishes its downloads, scans and map publication before the next stage starts. Failed work keeps its stage open.</p>
    {draft?<>
      {canAdmin?<Space wrap><label>Band width (m) <InputNumber min={512} max={100000} value={draft.bandMetres} onChange={n=>change({...draft,bandMetres:n??8000})}/></label>
        <label>Center longitude <InputNumber min={-180} max={180} value={draft.origin[0]} onChange={n=>n!==null&&change({...draft,origin:[n,draft.origin[1]]})}/></label>
        <label>Center latitude <InputNumber min={-85} max={85} value={draft.origin[1]} onChange={n=>n!==null&&change({...draft,origin:[draft.origin[0],n]})}/></label>
        <Button onClick={onPickOrigin}>Pick center on map</Button><Button disabled={!referencePoint} onClick={()=>referencePoint&&change({...draft,origin:referencePoint})}>Use picked center</Button>
        <Button onClick={()=>onLocate(draft.origin)}>Locate center</Button>
      </Space>:null}
      <small>The initial center is calculated from the official park geometry in Portugal’s projected coordinate system.</small>
      <Typography.Text>Scanner: LiDAR terrain</Typography.Text>
      {render(null)}
      {canAdmin?<Space wrap><Button disabled={draft.stages.length>=48} onClick={()=>add('STAGE')}>Add stage</Button><Button disabled={draft.stages.length>=48} onClick={()=>add('GROUP')}>Add group</Button>
        <Button onClick={()=>file.current?.click()}>Import GeoJSON area</Button><input ref={file} type="file" accept=".geojson,.json" hidden onChange={e=>{const selected=e.target.files?.[0];if(selected)void importArea(selected);e.target.value='';}}/>
        <Button type="primary" disabled={!online||busy} loading={busy} onClick={()=>void previewPlan()}>Preview plan</Button></Space>:null}
    </>:null}
    {status?.preview?<article aria-label="Scanning plan preview"><Progress percent={status.preview.total?Math.floor(status.preview.evaluated/status.preview.total*100):0}/>
      <p>{status.preview.assigned} assigned · {status.preview.overlaps} overlaps · {status.preview.unresolved} unresolved · {status.preview.evaluated-status.preview.assigned} uncovered</p>
      <p>{status.preview.partial} partly masked · {status.preview.fullyExcluded} fully excluded · {(status.preview.excludedSquareMetres/1e6).toFixed(2)} km² excluded</p>
      <small>Overlaps belong to the first matching enabled leaf. Unknown earlier selections leave cells unassigned. Counts use the frozen snapshots.</small>
      {status.preview.failure?<Alert type="error" message={status.preview.failure}/>:null}
      <Space wrap><Button disabled={!viewport||busy} onClick={()=>void showCells()}>Preview cells and masks in map view</Button>
        {canAdmin?<Button type="primary" disabled={!online||busy||!preview||status.preview.state!=='READY'||canonicalJson(draft)!==previewKey} onClick={()=>void apply()}>Apply this preview</Button>:null}</Space>
    </article>:null}
    {shownCells.length?<details><summary>Cell ownership and mask evidence</summary>{shownCells.map(cell=><div key={cell.x+':'+cell.y}>
      <Button size="small" onClick={()=>onLocate(cell.center)}>Cell {cell.x}, {cell.y}</Button> · {status?.stages.find(s=>s.id===cell.stageId)?.name??'Unassigned'} · band {cell.band}
      {cell.mask.components.filter(c=>c.coreSquareMetres>0).map(c=><p key={c.kind}>{c.kind==='URBAN'?'Urban footprint':'Unsuitable geology interior'}: {Math.round(c.coreSquareMetres)} m² · sources {c.sourceIds.join(', ')}</p>)}
      {cell.mask.diagnostics.length?<p>{cell.mask.diagnostics.join(' · ')}</p>:null}{cell.unknown.length?<p>Unresolved selection or priority conditions: {cell.unknown.length}</p>:null}
    </div>)}</details>:null}
    {status?.manualBatches.length?<details open={new URLSearchParams(window.location.search).has('manualRequest')}><summary>Manual batches</summary>{status.manualBatches.map(b=><p id={`scanning-manual-${b.id}`} key={b.id}>{new Date(b.createdAt).toLocaleString()} · {b.resolved}/{b.total} resolved · {b.blocked} blocked · {b.completedAt?'Completed':'Open'} · {b.pauseAfterCompletion?'Pauses on completion':'Continues on completion'}</p>)}</details>:null}
    <details><summary>Boundary source diagnostics</summary>{status?.diagnostics.map(s=><p key={s.id}><a href={s.sourceUrl} target="_blank" rel="noreferrer">{s.dataset}</a> · {s.status.toLowerCase()} · {s.importedFeatures}{s.expectedFeatures===null?'':` / ${s.expectedFeatures}`} features · {s.required?'Required':'Omitted'}{s.reason?` · ${s.reason}`:''}</p>)}</details>
  </section>;
}
