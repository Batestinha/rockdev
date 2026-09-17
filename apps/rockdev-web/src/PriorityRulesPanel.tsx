import {useEffect,useRef,useState} from 'react';
import {Alert,Button,Input,InputNumber,Progress,Select,Space,Switch,Typography} from 'antd';
import {PriorityRulesStatusSchema,PriorityRulesSaveSchema,RockdevGeoJsonAreaSchema,type PriorityRule,type PriorityRuleCondition,type PriorityRulesStatus} from '@topomare/rockdev-contracts';
import {apiRequest} from '@topomare/rockdev-web-ui';
type Area=ReturnType<typeof RockdevGeoJsonAreaSchema.parse>;
type Region={id:string;name:string;source:string};
const conditionNames={AREA:'Drawn area',ADMIN_AREA:'Administrative boundary',GEOLOGY:'Geological units',DISTANCE:'Distance from a reference',DATA_READY:'Source data availability',COVERAGE:'Scan coverage / freshness',TERRAIN:'Measured terrain'};
const defaultCondition=(kind:PriorityRuleCondition['kind']):PriorityRuleCondition=>{
  switch(kind){
    case 'AREA':return {kind,name:'Survey area',geometry:{type:'Polygon',coordinates:[]}};
    case 'ADMIN_AREA':return {kind,snapshotId:'00000000-0000-4000-8000-000000000000',featureId:'boundary',name:'Choose boundary'};
    case 'GEOLOGY':return {kind,field:'LITHOLOGY',value:'granite',minimumPercent:50};
    case 'DISTANCE':return {kind,reference:'BOULDERS',metres:2000};
    case 'DATA_READY':return {kind,value:true};
    case 'COVERAGE':return {kind,value:'MISSING'};
    case 'TERRAIN':return {kind,metric:'SLOPE',minimum:0,maximum:45};
  }
};
export function PriorityRulesPanel({online,drawnArea,referencePoint,onDrawArea,onPickPoint,onPreviewMap,onLocate,onApplied}:
  {online:boolean;drawnArea:Area|undefined;referencePoint:[number,number]|undefined;onDrawArea:()=>void;onPickPoint:()=>void;
    onPreviewMap:(cells:PriorityRulesStatus['examples'])=>void;onLocate:(point:[number,number])=>void;onApplied:()=>void}) {
  const [open,setOpen]=useState(false),[rules,setRules]=useState<PriorityRule[]>([]),[status,setStatus]=useState<PriorityRulesStatus>(),[regions,setRegions]=useState<Region[]>([]);
  const [revision,setRevision]=useState(0),[previewRevision,setPreviewRevision]=useState<number>(),[previewKey,setPreviewKey]=useState<string>();
  const [busy,setBusy]=useState(false),[error,setError]=useState<string>(),[message,setMessage]=useState<string>();
  const dirty=useRef(false),mounted=useRef(true),file=useRef<HTMLInputElement>(null);
  const key=JSON.stringify(rules),unchanged=previewKey===key;
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useEffect(()=>{if(!open||!online)return;const ac=new AbortController();let inFlight=false;
    const load=async()=>{if(inFlight)return;inFlight=true;try{
      const r=await apiRequest(`/v5/rockdev/detector/priorities${previewRevision?`?previewRevision=${previewRevision}`:''}`,{signal:ac.signal});
      if(!r.ok)throw Error('Could not refresh priority rules');const next=PriorityRulesStatusSchema.parse(await r.json());if(ac.signal.aborted)return;
      setStatus(next);setRevision(next.currentRevision);if(!dirty.current&&!previewRevision)setRules(next.rules);
      const rr=await apiRequest('/v5/rockdev/detector/priorities/regions',{signal:ac.signal});if(rr.ok&&!ac.signal.aborted)setRegions(await rr.json() as Region[]);
    }catch(e){if(!ac.signal.aborted)setError(e instanceof Error?e.message:'Could not refresh rules');}finally{inFlight=false;}};
    void load();const timer=setInterval(()=>void load(),5000);return()=>{ac.abort();clearInterval(timer);};
  },[open,online,previewRevision]);
  const change=(next:PriorityRule[])=>{dirty.current=true;setRules(next);setMessage(undefined);onPreviewMap([]);};
  const update=(index:number,value:PriorityRule)=>change(rules.map((r,i)=>i===index?value:r));
  const post=async(path:string,body:unknown)=>{const r=await apiRequest(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    const data=await r.json();if(!r.ok)throw Error(data.message??data.error??'Could not update priority rules');return data;};
  const preview=async()=>{setBusy(true);setError(undefined);try{
    const input=PriorityRulesSaveSchema.parse({requestId:crypto.randomUUID(),expectedRevision:revision,rules});
    const result=await post('/v5/rockdev/detector/priorities/preview',input);if(!mounted.current)return;
    setPreviewRevision(result.revision as number);setPreviewKey(key);setStatus(undefined);setMessage('Preview queued. The worker will evaluate the survey without changing its priorities.');
  }catch(e){setError(e instanceof Error&&e.name==='ZodError'?'Complete each condition with a valid value, area or reference point before previewing.':e instanceof Error?e.message:'Could not preview rules');}finally{setBusy(false);}};
  const apply=async()=>{if(!unchanged||!status?.evaluation.complete||!previewRevision)return;setBusy(true);setError(undefined);try{
    await post('/v5/rockdev/detector/priorities/apply',{revision:previewRevision,expectedRevision:revision});setRevision(previewRevision);dirty.current=false;
    setMessage('Rules applied to work that has not started. Running work retains its priority through publication.');onApplied();
  }catch(e){setError(e instanceof Error?e.message:'Could not apply rules');}finally{setBusy(false);}};
  const importBoundary=async(selected:File)=>{setBusy(true);setError(undefined);try{
    if(selected.size>2*1024**2)throw Error('Choose a GeoJSON boundary smaller than 2 MB');const document=JSON.parse(await selected.text());
    const feature=document.type==='FeatureCollection'?document.features?.length===1?document.features[0]:undefined:document.type==='Feature'?document:undefined;
    const geometry=RockdevGeoJsonAreaSchema.parse(feature?.geometry??document);
    const name=String(feature?.properties?.name??selected.name.replace(/\.geojson$|\.json$/u,''));
    const source=String(feature?.properties?.source??feature?.properties?.attribution??`Imported boundary: ${selected.name}`);
    const imported=await post('/v5/rockdev/detector/priorities/regions',{name,source,geometry});setRegions(r=>[...r,{id:imported.id as string,name,source}]);
    setMessage(`Boundary imported: ${name}. Choose it in an administrative boundary condition.`);
  }catch(e){setError(e instanceof Error?e.message:'Could not import boundary');}finally{setBusy(false);if(file.current)file.current.value='';}};
  return <section className="discovery-progress-card priority-rules" aria-label="Priority rules">
    <Button type="text" onClick={()=>setOpen(v=>!v)} aria-expanded={open}>Priority rules {open?'▴':'▾'}</Button>
    {open?<><Typography.Paragraph>Manual selections run first. Rules adjust automatic work; waiting time also contributes. Eligible work that can finish a partial cell wins ties. A blocked cell never holds the worker.</Typography.Paragraph>
      {status?.geography?<article className="priority-rule" aria-label="Geographic discovery order">
        <Typography.Text strong>Geographic discovery order</Typography.Text>
        <ol><li>Explicit manual selections</li>{status.geography.phases.map(p=><li key={p.phase}>{p.name} · {p.cells.toLocaleString()} survey cells</li>)}</ol>
        <p>Other rules apply within each geographic phase. Outward expansion uses 8 km bands measured from the entire park boundary, including Sesimbra. Running work finishes; blocked cells do not hold the worker.</p>
        {status.geography.sources.some(s=>s.status==='UNAVAILABLE')?<Alert type="warning" message={`Boundary data pending: ${status.geography.sources.filter(s=>s.status==='UNAVAILABLE').map(s=>s.name).join(', ')}. Their additional cells cannot receive geographic priority until the boundaries are available.`}/>:null}
        <details><summary>Official boundary sources</summary>{status.geography.sources.map(source=><p key={source.name}><a href={source.url} target="_blank" rel="noreferrer">{source.name}</a> · {source.status==='COMPLETE'?`${source.features.toLocaleString()} features`:'Unavailable — awaiting boundary data'}</p>)}</details>
      </article>:null}
      {rules.map((rule,index)=><article className="priority-rule" key={rule.id}>
        <Space wrap><Input aria-label={`Rule ${index+1} name`} value={rule.name} maxLength={120} onChange={e=>update(index,{...rule,name:e.target.value})}/>
          <Switch aria-label={`Enable ${rule.name}`} checked={rule.enabled} onChange={enabled=>update(index,{...rule,enabled})}/>
          <Button danger onClick={()=>change(rules.filter((_,i)=>i!==index))}>Remove rule</Button></Space>
        <Space wrap><label>Priority adjustment <InputNumber aria-label={`${rule.name} adjustment`} min={-100} max={100} value={rule.adjustment} onChange={n=>update(index,{...rule,adjustment:n??0})}/></label>
          <Select aria-label={`${rule.name} matching`} value={rule.match} options={[{value:'ALL',label:'All conditions'},{value:'ANY',label:'Any condition'}]} onChange={match=>update(index,{...rule,match})}/></Space>
        {rule.conditions.map((condition,ci)=>{
          const set=(next:PriorityRuleCondition)=>update(index,{...rule,conditions:rule.conditions.map((c,i)=>i===ci?next:c)});
          return <div className="priority-condition" key={ci}>
            <Select aria-label={`Rule ${index+1} condition ${ci+1}`} value={condition.kind} options={Object.entries(conditionNames).map(([value,label])=>({value,label}))} onChange={kind=>set(defaultCondition(kind))}/>
            {condition.kind==='AREA'?<><Input aria-label="Area name" value={condition.name} onChange={e=>set({...condition,name:e.target.value})}/>
              <Space wrap><Button onClick={onDrawArea}>Draw area on map</Button><Button disabled={!drawnArea} onClick={()=>drawnArea&&set({...condition,geometry:drawnArea})}>Use drawn area</Button></Space>
              <small>{condition.geometry.coordinates.length?'Area chosen. Draw again to replace it.':'Draw and use an area before previewing this rule.'}</small></>:null}
            {condition.kind==='ADMIN_AREA'?<><Select aria-label="Administrative boundary" value={condition.snapshotId} placeholder="Import or choose a boundary" options={regions.map(r=>({value:r.id,label:r.name}))} onChange={id=>set({...condition,snapshotId:id,featureId:id,name:regions.find(r=>r.id===id)!.name})}/>
              <Button onClick={()=>file.current?.click()}>Import GeoJSON boundary</Button><small>One polygon or multipolygon feature, with name and source properties. Bounding boxes are not administrative boundaries.</small></>:null}
            {condition.kind==='GEOLOGY'?<><Select aria-label="Geological field" value={condition.field} options={[{value:'LITHOLOGY',label:'Lithology'},{value:'UNIT',label:'Unit name'}]} onChange={field=>set({...condition,field})}/>
              <Input aria-label="Geological value" value={condition.value} onChange={e=>set({...condition,value:e.target.value})}/>
              <label>Minimum cell coverage (%) <InputNumber min={1} max={100} value={condition.minimumPercent} onChange={n=>set({...condition,minimumPercent:n??50})}/></label>
              <small>Uses structured geological units with known scale. LNEG sheet colours are not interpreted.</small></>:null}
            {condition.kind==='DISTANCE'?<><Select aria-label="Reference feature" value={condition.reference} options={[{value:'BOULDERS',label:'Recorded boulders'},{value:'POINT',label:'Chosen point'}]} onChange={reference=>set({...condition,reference})}/>
              <label>Within metres <InputNumber min={0} max={100000} value={condition.metres} onChange={n=>set({...condition,metres:n??0})}/></label>
              {condition.reference==='POINT'?<><Space wrap><Button onClick={onPickPoint}>Pick reference on map</Button><Button disabled={!referencePoint} onClick={()=>referencePoint&&set({...condition,point:referencePoint})}>Use picked point</Button></Space>
                <small>{condition.point?`${condition.point[1].toFixed(5)}, ${condition.point[0].toFixed(5)}`:'Choose a reference point.'}</small></>:null}</>:null}
            {condition.kind==='DATA_READY'?<Select aria-label="Data availability" value={String(condition.value)} options={[{value:'true',label:'Source data registered'},{value:'false',label:'Source data not registered'}]} onChange={v=>set({...condition,value:v==='true'})}/>:null}
            {condition.kind==='COVERAGE'?<Select aria-label="Coverage condition" value={condition.value} options={[{value:'MISSING',label:'Missing usable published coverage'},{value:'OUTDATED',label:'New source / detector scan pending over previous coverage'},{value:'READY',label:'Current scan and layers ready'}]} onChange={value=>set({...condition,value})}/>:null}
            {condition.kind==='TERRAIN'?<><Select aria-label="Terrain statistic" value={condition.metric} options={[{value:'SLOPE',label:'Mean slope (degrees)'},{value:'ROUGHNESS',label:'Local roughness (metres)'}]} onChange={metric=>set({...condition,metric})}/>
              <label>Minimum <InputNumber min={0} value={condition.minimum} onChange={n=>set({...condition,minimum:n??0})}/></label><label>Maximum <InputNumber min={0} value={condition.maximum} onChange={n=>set({...condition,maximum:n??0})}/></label>
              <small>Slope is the mean of valid native pixels. Roughness is RMS deviation from the local 3 × 3 pixel mean. Unavailable statistics are Unknown and never block acquisition.</small></>:null}
            <Button size="small" disabled={rule.conditions.length===1} onClick={()=>update(index,{...rule,conditions:rule.conditions.filter((_,i)=>i!==ci)})}>Remove condition</Button>
          </div>;
        })}
        <Button disabled={rule.conditions.length>=8} onClick={()=>update(index,{...rule,conditions:[...rule.conditions,defaultCondition('DATA_READY')]})}>Add condition</Button>
        {unchanged&&status?.matches.find(m=>m.id===rule.id)?<div>{status.matches.find(m=>m.id===rule.id)!.matched.toLocaleString()} matching cells · {status.matches.find(m=>m.id===rule.id)!.unknown.toLocaleString()} unknown</div>:null}
      </article>)}
      <input ref={file} type="file" accept=".geojson,.json,application/geo+json,application/json" hidden onChange={e=>{const selected=e.target.files?.[0];if(selected)void importBoundary(selected);}}/>
      <Space wrap><Button disabled={rules.length>=24} onClick={()=>change([...rules,{id:crypto.randomUUID(),name:`Rule ${rules.length+1}`,enabled:true,adjustment:30,match:'ALL',conditions:[defaultCondition('DATA_READY')]}])}>Add rule</Button>
        <Button disabled={!online||busy} loading={busy} onClick={()=>void preview()}>Preview rule effects</Button>
        <Button type="primary" disabled={!online||busy||!unchanged||!status?.evaluation.complete||!previewRevision||revision===previewRevision} onClick={()=>void apply()}>Apply previewed rules</Button></Space>
      {status&&previewRevision&&unchanged?<div role="status"><Progress percent={status.evaluation.total?Math.round(status.evaluation.evaluated/status.evaluation.total*100):status.evaluation.complete?100:0}/>
        <div>{status.evaluation.evaluated.toLocaleString()} / {status.evaluation.total.toLocaleString()} cells evaluated · {status.evaluation.affected.toLocaleString()} adjusted · {status.evaluation.unknown.toLocaleString()} with unknown inputs</div>
        {!status.evaluation.complete?<div>{status.evaluation.job?.failureCode?`Evaluation will retry${status.evaluation.job.retryAt?` after ${new Date(status.evaluation.job.retryAt).toLocaleTimeString()}`:''}.`:'Waiting for or using the shared worker. Current priorities remain active.'}</div>:null}
        <Button disabled={!status.examples.length} onClick={()=>onPreviewMap(status.examples)}>Show preview on map</Button>
        <small>Map shows up to 100 highest scoring or unknown cells; counts include the full survey.</small>
        <details><summary>Priority explanations</summary>{status.examples.slice(0,20).map(c=><div key={`${c.x}:${c.y}`}>
          <Button type="link" onClick={()=>onLocate(c.center)}>Cell {c.x}, {c.y}</Button> {c.score>0?'+':''}{c.score} · {c.reasons.join(' · ')||'No matching boost'}{c.unknownRules.length?' · Unknown inputs':''}</div>)}</details>
      </div>:null}
      <Typography.Text type="secondary">Rule boosts are bounded to −100…+100. They change order, not scan eligibility. Edits take effect only after preview and apply.</Typography.Text>
      {message?<Alert type="info" message={message}/>:null}{error?<Alert type="error" message={error}/>:null}
    </>:null}
  </section>;
}
