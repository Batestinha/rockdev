import {useCallback,useEffect,useRef,useState} from 'react';
import {Alert,Button,Checkbox,Collapse,Input,InputNumber,Select,Space,Switch,Typography} from 'antd';
import type {ScanningSelection,ScanningSourcePackage} from '@topomare/rockdev-contracts';
import type {usePrioritySelection} from './use-priority-selection.js';
import {useLanguage} from './language.js';
import {readScanningSourceFile} from './scanning-source-file.js';
import {OverlayObjectPicker,type OverlayPickerContext} from './OverlayObjectPicker.js';
import {commandScanningSelection,completeScanningSourceRefresh,configureScanningSource,controlScanningSelectionQueue,
  failScanningSourceRefresh,loadScanningSelections,loadScanningSourceFeatures,loadScanningSources,orderScanningSelections,
  requestScanningSourceRefresh} from './scanning-selections-api.js';

type SelectionHook=ReturnType<typeof usePrioritySelection>;
type Props={online:boolean;canAdmin:boolean;selecting:boolean;selection:SelectionHook;onSelecting:(value:boolean)=>void;onChanged:()=>void;objects?:OverlayPickerContext};
const stateLabel:Record<ScanningSelection['state'],string>={DRAFT:'Draft',QUEUED:'Queued',PAUSED:'Paused',CANCELLED:'Cancelled',COMPLETED:'Completed'};

export function ManualScanningSelectionsPanel({online,canAdmin,selecting,selection,onSelecting,onChanged,objects}:Props){
  const {t,tm,dateLocale}=useLanguage();
  const [status,setStatus]=useState<Awaited<ReturnType<typeof loadScanningSelections>>>(),[sources,setSources]=useState<Awaited<ReturnType<typeof loadScanningSources>>>();
  const [error,setError]=useState<string>(),[notice,setNotice]=useState<string>(),[busy,setBusy]=useState(false);
  const [name,setName]=useState(''),[kind,setKind]=useState<'FRESH'|'MAINTENANCE'>('FRESH');
  const [geology,setGeology]=useState(true),[settlements,setSettlements]=useState(true),[pauseAfter,setPauseAfter]=useState(false);
  const [editing,setEditing]=useState<ScanningSelection>();
  const [historyOpen,setHistoryOpen]=useState(false);
  const [targetId,setTargetId]=useState<string>(),[sourceId,setSourceId]=useState<string>(),[featureIds,setFeatureIds]=useState<string[]>([]),[wholeSource,setWholeSource]=useState(true);
  const [features,setFeatures]=useState<Awaited<ReturnType<typeof loadScanningSourceFeatures>>['items']>([]),[featuresLoading,setFeaturesLoading]=useState(false);
  const [editingSource,setEditingSource]=useState<ScanningSourcePackage>(),[sourceLabel,setSourceLabel]=useState(''),[sourceKey,setSourceKey]=useState(''),[adapterKey,setAdapterKey]=useState('geojson-file');
  const [sourceConfig,setSourceConfig]=useState<Record<string,unknown>>({}),[sourceEnabled,setSourceEnabled]=useState(true);
  const [refreshDays,setRefreshDays]=useState(30),[sourceFile,setSourceFile]=useState<File>();
  const mounted=useRef(true),running=useRef(false),refreshSequence=useRef(0),fileInput=useRef<HTMLInputElement>(null);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;refreshSequence.current++;};},[]);
  const refresh=useCallback(async(signal?:AbortSignal)=>{
    const sequence=++refreshSequence.current;
    const [next,nextSources]=await Promise.all([loadScanningSelections(signal),loadScanningSources(signal)]);
    if(!mounted.current||signal?.aborted||sequence!==refreshSequence.current)return;
    setStatus(next);setSources(nextSources);
  },[]);
  useEffect(()=>{
    if(!online||!canAdmin)return;const controller=new AbortController();let loading=false;
    const load=async()=>{if(loading||running.current||document.visibilityState==='hidden')return;loading=true;
      try{await refresh(controller.signal);}catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Could not load manual selections');}finally{loading=false;}};
    void load();const timer=setInterval(()=>void load(),15_000),returned=()=>void load();
    document.addEventListener('visibilitychange',returned);
    return()=>{controller.abort();clearInterval(timer);document.removeEventListener('visibilitychange',returned);};
  },[online,canAdmin,refresh]);
  const chosenSource=sources?.sources.find(source=>source.id===sourceId),snapshotId=chosenSource?.activeSnapshotId;
  useEffect(()=>{
    setFeatures([]);setFeatureIds([]);setFeaturesLoading(false);
    if(!snapshotId||!online)return;const controller=new AbortController();setFeaturesLoading(true);
    void loadScanningSourceFeatures(snapshotId,controller.signal).then(value=>{if(!controller.signal.aborted)setFeatures(value.items);})
      .catch(e=>{if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Could not load source features');})
      .finally(()=>{if(!controller.signal.aborted)setFeaturesLoading(false);});
    return()=>controller.abort();
  },[snapshotId,online]);
  const active=status?.items.filter(item=>!['CANCELLED','COMPLETED'].includes(item.state))??[];
  const history=status?.items.filter(item=>['CANCELLED','COMPLETED'].includes(item.state))
    .sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))??[];
  const queued=active.filter(item=>['QUEUED','PAUSED'].includes(item.state)).sort((a,b)=>
    Number(a.kind==='MAINTENANCE')-Number(b.kind==='MAINTENANCE')||(a.queuePosition??0)-(b.queuePosition??0));
  const activeIds=active.map(item=>item.id).join(':');
  useEffect(()=>{if(!targetId||!active.some(item=>item.id===targetId))setTargetId(active[0]?.id);},[targetId,activeIds]);
  const run=async(work:()=>Promise<unknown>)=>{
    if(!online||!canAdmin||running.current)return;running.current=true;setBusy(true);setError(undefined);setNotice(undefined);
    try{await work();if(mounted.current){await refresh();onChanged();}}
    catch(e){if(mounted.current)setError(e instanceof Error?e.message:'Could not update manual scanning');}
    finally{running.current=false;if(mounted.current)setBusy(false);}
  };
  const mutate=(item:ScanningSelection,action:'QUEUE'|'PAUSE'|'RESUME'|'CANCEL')=>commandScanningSelection({
    action,requestId:crypto.randomUUID(),selectionId:item.id,expectedRevision:item.revision});
  const resetEditor=()=>{setEditing(undefined);selection.clear();onSelecting(false);setName('');setKind('FRESH');setGeology(true);setSettlements(true);setPauseAfter(false);};
  const saveCells=()=>void run(async()=>{
    let item=editing;
    if(!item){const created=await commandScanningSelection({action:'CREATE',requestId:crypto.randomUUID(),selectionId:crypto.randomUUID(),name,kind,
      filters:{geology,settlements},pauseAfterCompletion:pauseAfter});item=created.selection;setEditing(item);setTargetId(item.id);}
    // Retain the created draft and revision if the second request fails.
    const saved=await commandScanningSelection({action:'REPLACE_CELLS',requestId:crypto.randomUUID(),selectionId:item.id,
      expectedRevision:item.revision,cells:selection.cells.map(({x,y})=>({x,y})),name,
      filters:{geology,settlements},pauseAfterCompletion:pauseAfter});
    setNotice(t('{value1} saved with {value2} cells.',{value1:saved.selection.name,value2:saved.selection.cellCount.toLocaleString(dateLocale)}));resetEditor();
  });
  const editCells=(item:ScanningSelection)=>void run(async()=>{
    if(!await selection.loadSelection(item.id,item.revision))return;setEditing(item);setName(item.name);setKind(item.kind);
    setGeology(item.filters.geology);setSettlements(item.filters.settlements);setPauseAfter(item.pauseAfterCompletion);onSelecting(true);
  });
  const move=(item:ScanningSelection,delta:number)=>void run(async()=>{
    if(!status)return;const ids=queued.map(row=>row.id),from=ids.indexOf(item.id),to=from+delta;
    if(from<0||to<0||to>=ids.length||queued[to]!.kind!==item.kind)return;
    [ids[from],ids[to]]=[ids[to]!,ids[from]!];await orderScanningSelections(status.queueGeneration,ids);
  });
  const addSource=()=>void run(async()=>{
    const target=active.find(item=>item.id===targetId);
    if(!target||!snapshotId||!chosenSource)return;
    await commandScanningSelection({action:'ADD_SOURCE',requestId:crypto.randomUUID(),selectionId:target.id,expectedRevision:target.revision,
      snapshotId,...(!wholeSource?{featureIds}: {})});
    setNotice(t('{value1} added to {value2}.',{value1:chosenSource.label,value2:target.name}));
  });
  const adapter=sources?.adapters.find(item=>item.key===adapterKey);
  const clearSourceEditor=()=>{setEditingSource(undefined);setSourceLabel('');setSourceKey('');setAdapterKey('geojson-file');setSourceConfig({});setRefreshDays(30);setSourceEnabled(true);};
  const editSource=(source:ScanningSourcePackage)=>{
    setEditingSource(source);setSourceLabel(source.label);setSourceKey(source.key);setAdapterKey(source.adapter.key);
    setSourceConfig(source.adapter.config);setRefreshDays(source.refreshDays);setSourceEnabled(source.enabled);
  };
  const configureSource=()=>void run(async()=>{
    if(!adapter)return;
    await configureScanningSource({requestId:crypto.randomUUID(),expectedRevision:editingSource?.revision??0,id:editingSource?.id??crypto.randomUUID(),
      key:sourceKey,label:sourceLabel,adapter:{key:adapter.key,kind:adapter.kind,config:sourceConfig},refreshDays,enabled:sourceEnabled});
    clearSourceEditor();setNotice(t('Source package saved.'));
  });
  const refreshSource=(source:ScanningSourcePackage)=>void run(async()=>{
    const capability=sources?.adapters.find(item=>item.key===source.adapter.key);
    if(capability?.mode!=='UPLOAD'){
      await requestScanningSourceRefresh({requestId:crypto.randomUUID(),sourceId:source.id,expectedRevision:source.revision,reason:'ON_DEMAND'});
      setNotice(t('{value1} refresh queued for its {value2} adapter.',{value1:source.label,value2:source.adapter.key}));return;
    }
    if(!sourceFile)return;
    const file=sourceFile,imported=await readScanningSourceFile(file,source.adapter.config);
    const snapshot=await requestScanningSourceRefresh({requestId:crypto.randomUUID(),sourceId:source.id,expectedRevision:source.revision,reason:'ON_DEMAND'}) as {snapshotId:string};
    try{await completeScanningSourceRefresh({requestId:crypto.randomUUID(),snapshotId:snapshot.snapshotId,...imported});}
    catch(caught){
      await failScanningSourceRefresh({requestId:crypto.randomUUID(),snapshotId:snapshot.snapshotId,
        failure:String(caught instanceof Error?caught.message:caught).slice(0,2000)}).catch(()=>undefined);throw caught;
    }
    setSourceFile(undefined);if(fileInput.current)fileInput.current.value='';
    setNotice(t('{value1} refreshed from {value2}; existing selections remain pinned to their reviewed snapshot.',{value1:source.label,value2:file.name}));
  });
  const disabled=!online||busy;
  const renderSelection=(item:ScanningSelection)=><article key={item.id} className="discovery-work-row">
    <strong>{item.name}</strong> <span>{t(stateLabel[item.state])} · {t(item.kind==='FRESH'?'Fresh':'Maintenance')} · {t('{count} cells',{count:item.cellCount.toLocaleString(dateLocale)})}</span>
    {item.preparing?<small>{t('Preparing {done} of {total} cells',{done:item.preparedCount.toLocaleString(dateLocale),total:item.cellCount.toLocaleString(dateLocale)})}</small>:null}
    <small>{t('Geology {geology} · settlements {settlements} · {count} source packages',{geology:t(item.filters.geology?'on':'off'),settlements:t(item.filters.settlements?'on':'off'),count:item.sourceCount})}</small>
    <Space wrap>
      {item.state==='DRAFT'?<Button size="small" disabled={!item.cellCount||disabled} onClick={()=>void run(()=>mutate(item,'QUEUE'))}>{t('Queue')}</Button>:null}
      {item.state==='QUEUED'?<Button size="small" disabled={disabled} onClick={()=>void run(()=>mutate(item,'PAUSE'))}>{t('Pause')}</Button>:null}
      {item.state==='PAUSED'?<Button size="small" disabled={disabled} onClick={()=>void run(()=>mutate(item,'RESUME'))}>{t('Resume')}</Button>:null}
      {!['CANCELLED','COMPLETED'].includes(item.state)?<Button size="small" disabled={disabled||!!editing} onClick={()=>editCells(item)}>{t('Edit cells')}</Button>:null}
      {!['CANCELLED','COMPLETED'].includes(item.state)?<Button size="small" danger disabled={disabled||editing?.id===item.id} onClick={()=>void run(()=>mutate(item,'CANCEL'))}>{t('Cancel')}</Button>:null}
      {['QUEUED','PAUSED'].includes(item.state)?<><Button size="small" disabled={disabled||queued[queued.indexOf(item)-1]?.kind!==item.kind} onClick={()=>move(item,-1)}>{t('Up')}</Button>
        <Button size="small" disabled={disabled||queued[queued.indexOf(item)+1]?.kind!==item.kind} onClick={()=>move(item,1)}>{t('Down')}</Button></>:null}
    </Space>
  </article>;
  if(!canAdmin)return null;
  return <section className="discovery-progress-card manual-scanning-selections" aria-label={t('Manual scanning selections')}>
    <Typography.Title level={4}>{t('Manual scanning selections')}</Typography.Title>
    <Typography.Paragraph type="secondary">{t('Select any mainland cells or configured administrative areas. Fresh selections run before maintenance. Source refreshes never change saved selections.')}</Typography.Paragraph>
    <Space wrap><Button disabled={disabled} type={selecting?'primary':'default'} onClick={()=>onSelecting(!selecting)}>{t(selecting?'Finish selecting':'Select cells on map')}</Button>
      <Button disabled={disabled||!status} onClick={()=>status&&void run(()=>controlScanningSelectionQueue(status.queueGeneration,!status.queuePaused))}>{t(status?.queuePaused?'Resume queue':'Pause queue')}</Button></Space>
    {selecting?<><p>{t('Click selects one cell; Ctrl/Cmd-click toggles. Drag selects freely; Shift adds, Alt removes, and Space-drag pans.')}</p>
      <Select aria-label={t('Selection operation')} value={selection.mode} onChange={value=>selection.setMode(value)} options={['REPLACE','ADD','REMOVE'].map(value=>({value,label:t(value[0]+value.slice(1).toLowerCase())}))}/>
      <span role="status"> {t('{count} cells selected',{count:selection.cells.length.toLocaleString(dateLocale)})}{selection.busy?' · '+t('Loading cells…'):''}</span>
      <Space wrap><Button disabled={!selection.canUndo||busy||selection.busy} onClick={selection.undo}>{t('Undo')}</Button><Button disabled={busy||selection.busy} onClick={selection.clear}>{t('Clear')}</Button></Space></>:null}
    {selection.error?<Alert type="error" message={tm(selection.error)}/>:null}
    <div className="manual-selection-editor">
      <Input aria-label={t('Selection name')} placeholder={t('Selection name')} value={name} maxLength={200} onChange={event=>setName(event.target.value)}/>
      <Select aria-label={t('Selection kind')} value={kind} disabled={!!editing||disabled} onChange={setKind} options={[{value:'FRESH',label:t('Fresh scan')},{value:'MAINTENANCE',label:t('Maintenance rescan')}]}/>
      <Checkbox checked={geology} onChange={event=>setGeology(event.target.checked)}>{t('Apply geology filter')}</Checkbox>
      <Checkbox checked={settlements} onChange={event=>setSettlements(event.target.checked)}>{t('Apply settlement filter')}</Checkbox>
      <Checkbox checked={pauseAfter} onChange={event=>setPauseAfter(event.target.checked)}>{t('Pause queue after completion')}</Checkbox>
      <Space wrap><Button type="primary" disabled={disabled||selection.busy||!name.trim()} onClick={saveCells}>{t(editing?'Save cell changes':'Save as new draft')}</Button>
        {editing?<Button disabled={busy} onClick={resetEditor}>{t('Cancel edit')}</Button>:null}</Space>
    </div>
    {objects?<OverlayObjectPicker {...objects} online={online} disabled={disabled||!!editing} drafts={active.filter(s=>s.state==='DRAFT')} kind={kind}
      createDraft={async fallbackName=>{
        const result=await commandScanningSelection({action:'CREATE',requestId:crypto.randomUUID(),selectionId:crypto.randomUUID(),name:name.trim()||fallbackName,
          kind,filters:{geology,settlements},pauseAfterCompletion:pauseAfter});setTargetId(result.selection.id);return result.selection;
      }} onChanged={async()=>{await refresh();onChanged();}}/>:null}
    {status?.queuePaused?<Alert type="info" message={t('The selection queue is paused. Running work may finish; no next selection is admitted.')}/>:null}
    <div className="manual-selection-list">{active.map(renderSelection)}</div>
    {status&&!active.length?<Typography.Paragraph type="secondary">{t('No active selections.')}</Typography.Paragraph>:null}
    {history.length?<details className="manual-selection-history" open={historyOpen} onToggle={event=>setHistoryOpen(event.currentTarget.open)}>
      <summary>{t('History ({count})',{count:history.length.toLocaleString(dateLocale)})}</summary>
      {historyOpen?<div className="manual-selection-list">{history.map(renderSelection)}</div>:null}
    </details>:null}
    <Collapse items={[{key:'areas',label:t('Administrative source packages'),children:<>
      <Typography.Paragraph type="secondary">{t('Choose a whole dataset or named features. These areas are selection tools, not statements of walking permission.')}</Typography.Paragraph>
      <Space direction="vertical" style={{width:'100%'}}>
        <Select aria-label={t('Target selection')} value={targetId} onChange={setTargetId} options={active.map(item=>({value:item.id,label:item.name}))}/>
        <Select aria-label={t('Source package')} value={sourceId} onChange={setSourceId} options={(sources?.sources??[]).map(source=>({value:source.id,label:source.label+' · '+t(source.refreshState)}))}/>
        <Checkbox checked={wholeSource} onChange={event=>setWholeSource(event.target.checked)}>{t('Select whole dataset')}</Checkbox>
        {!wholeSource?<Select mode="multiple" aria-label={t('Named source features')} value={featureIds} onChange={setFeatureIds} loading={featuresLoading} optionFilterProp="label"
          options={features.map(feature=>({value:feature.key,label:feature.name}))}/>:null}
        <Button disabled={disabled||!targetId||!snapshotId||editing?.id===targetId||(!wholeSource&&(featuresLoading||!featureIds.length))} onClick={addSource}>{t('Add administrative cells')}</Button>
      </Space>
      <hr/>
      <Space direction="vertical" style={{width:'100%'}}>
        <Input aria-label={t('Source label')} placeholder={t('Dataset label')} value={sourceLabel} maxLength={200} onChange={event=>setSourceLabel(event.target.value)}/>
        <Input aria-label={t('Source key')} placeholder="stable.source.key" value={sourceKey} maxLength={120} onChange={event=>setSourceKey(event.target.value)}/>
        <Select aria-label={t('Source format')} value={adapterKey} onChange={key=>{setAdapterKey(key);setSourceConfig({});}}
          options={(sources?.adapters??[]).map(capability=>({value:capability.key,label:t(capability.label)}))}/>
        {adapter?.fields.map(field=><Input key={field.key} aria-label={t(field.label)} placeholder={t(field.label)+(field.required?' *':'')}
          type={field.format==='URL'?'url':'text'} value={String(sourceConfig[field.key]??'')} maxLength={field.format==='URL'?4000:200}
          onChange={event=>setSourceConfig(current=>{const next={...current};if(event.target.value)next[field.key]=event.target.value;else delete next[field.key];return next;})}/>)}
        <Typography.Text type="secondary">{t('Use GeoJSON feature IDs, or choose a stable ID field. Array positions are never used as identities.')}</Typography.Text>
        <label>{t('Refresh interval (days)')} <InputNumber min={1} max={3650} value={refreshDays} onChange={value=>setRefreshDays(value??30)}/></label>
        <label><Switch checked={sourceEnabled} onChange={setSourceEnabled}/> {t('Source enabled')}</label>
        <Space><Button disabled={disabled||!sourceLabel.trim()||!sourceKey.trim()||!adapter||adapter.fields.some(field=>field.required&&!String(sourceConfig[field.key]??'').trim())}
          onClick={configureSource}>{t(editingSource?'Save source changes':'Register source package')}</Button>
          {editingSource?<Button disabled={busy} onClick={clearSourceEditor}>{t('Cancel edit')}</Button>:null}</Space>
      </Space>
      <hr/>
      <input ref={fileInput} aria-label={t('Structured GeoJSON snapshot')} type="file" accept="application/geo+json,application/json,.geojson,.json"
        disabled={disabled} onChange={event=>setSourceFile(event.target.files?.[0])}/>
      {(sources?.sources??[]).map(source=>{
        const upload=sources?.adapters.find(capability=>capability.key===source.adapter.key)?.mode==='UPLOAD';
        return <div key={source.id} className="discovery-work-row"><span>{source.label} · {t('Every {count} days',{count:source.refreshDays})} · {t(source.refreshState)}</span>
          <Space wrap><Button size="small" disabled={disabled||!source.enabled||!!source.pendingSnapshotId||(upload&&!sourceFile)} onClick={()=>refreshSource(source)}>{t('Refresh now')}</Button>
            <Button size="small" disabled={disabled} onClick={()=>editSource(source)}>{t('Edit source')}</Button>
            {upload&&source.pendingSnapshotId?<Button size="small" disabled={disabled} onClick={()=>void run(()=>failScanningSourceRefresh({
              requestId:crypto.randomUUID(),snapshotId:source.pendingSnapshotId,failure:'Upload cancelled by administrator'}))}>{t('Discard incomplete upload')}</Button>:null}</Space>
        </div>;
      })}
    </>}]} />
    {notice?<Alert type="success" closable onClose={()=>setNotice(undefined)} message={notice}/>:null}
    {error?<Alert type="error" closable onClose={()=>setError(undefined)} message={tm(error)}/>:null}
  </section>;
}
