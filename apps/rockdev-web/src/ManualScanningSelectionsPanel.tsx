import {useCallback,useEffect,useRef,useState} from 'react';
import {Alert,Button,Checkbox,Input,Select,Space,Typography} from 'antd';
import type {ScanningSelection} from '@topomare/rockdev-contracts';
import type {usePrioritySelection} from './use-priority-selection.js';
import {useLanguage} from './language.js';
import {OverlayObjectPicker,type OverlayPickerContext} from './OverlayObjectPicker.js';
import {commandScanningSelection,controlScanningSelectionQueue,loadScanningSelections,orderScanningSelections} from './scanning-selections-api.js';

type SelectionHook=ReturnType<typeof usePrioritySelection>;
type Props={online:boolean;canAdmin:boolean;selecting:boolean;selection:SelectionHook;onSelecting:(value:boolean)=>void;onChanged:()=>void;objects?:OverlayPickerContext};
const stateLabel:Record<ScanningSelection['state'],string>={DRAFT:'Draft',QUEUED:'Queued',PAUSED:'Paused',CANCELLED:'Cancelled',COMPLETED:'Completed'};

export function ManualScanningSelectionsPanel({online,canAdmin,selecting,selection,onSelecting,onChanged,objects}:Props){
  const {t,tm,dateLocale}=useLanguage();
  const [status,setStatus]=useState<Awaited<ReturnType<typeof loadScanningSelections>>>();
  const [error,setError]=useState<string>(),[notice,setNotice]=useState<string>(),[busy,setBusy]=useState(false);
  const [name,setName]=useState(''),[kind,setKind]=useState<'FRESH'|'MAINTENANCE'>('FRESH');
  const [geology,setGeology]=useState(true),[settlements,setSettlements]=useState(true),[pauseAfter,setPauseAfter]=useState(false);
  const [editing,setEditing]=useState<ScanningSelection>();
  const [historyOpen,setHistoryOpen]=useState(false);
  const pendingCreate=useRef<{binding:string;command:Parameters<typeof commandScanningSelection>[0]}|undefined>(undefined);
  const mounted=useRef(true),running=useRef(false),refreshSequence=useRef(0);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;refreshSequence.current++;};},[]);
  const refresh=useCallback(async(signal?:AbortSignal)=>{
    const sequence=++refreshSequence.current;
    const next=await loadScanningSelections(signal);
    if(!mounted.current||signal?.aborted||sequence!==refreshSequence.current)return;
    setStatus(next);
  },[]);
  useEffect(()=>{
    if(!online||!canAdmin)return;const controller=new AbortController();let loading=false;
    const load=async()=>{if(loading||running.current||document.visibilityState==='hidden')return;loading=true;
      try{await refresh(controller.signal);}catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Could not load manual selections');}finally{loading=false;}};
    void load();const timer=setInterval(()=>void load(),15_000),returned=()=>void load();
    document.addEventListener('visibilitychange',returned);
    return()=>{controller.abort();clearInterval(timer);document.removeEventListener('visibilitychange',returned);};
  },[online,canAdmin,refresh]);
  const active=status?.items.filter(item=>!['CANCELLED','COMPLETED'].includes(item.state))??[];
  const history=status?.items.filter(item=>['CANCELLED','COMPLETED'].includes(item.state))
    .sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))??[];
  const queued=active.filter(item=>['QUEUED','PAUSED'].includes(item.state)).sort((a,b)=>
    Number(a.kind==='MAINTENANCE')-Number(b.kind==='MAINTENANCE')||(a.queuePosition??0)-(b.queuePosition??0));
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
      filters:{geology,settlements},pauseAfterCompletion:pauseAfter});item=created.selection;setEditing(item);}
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
    <Typography.Paragraph type="secondary">{t('Select mainland cells or dataset items. Fresh selections run before maintenance. Source refreshes never change saved selections.')}</Typography.Paragraph>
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
      <Space wrap><Button type="primary" disabled={disabled||selection.busy||!name.trim()||!editing&&!selection.cells.length} onClick={saveCells}>{t(editing?'Save cell changes':'Save as new draft')}</Button>
        {editing?<Button disabled={busy} onClick={resetEditor}>{t('Cancel edit')}</Button>:null}</Space>
    </div>
    {objects?<OverlayObjectPicker {...objects} online={online} disabled={disabled||!!editing} drafts={active.filter(s=>s.state==='DRAFT')} kind={kind}
      createDraft={async fallbackName=>{
        const values={name:name.trim()||fallbackName,kind,filters:{geology,settlements},pauseAfterCompletion:pauseAfter},binding=JSON.stringify(values);
        if(pendingCreate.current?.binding!==binding)pendingCreate.current={binding,command:{action:'CREATE',requestId:crypto.randomUUID(),selectionId:crypto.randomUUID(),...values}};
        const result=await commandScanningSelection(pendingCreate.current.command);pendingCreate.current=undefined;return result.selection;
      }} onChanged={async()=>{await refresh();onChanged();}}/>:null}
    {status?.queuePaused?<Alert type="info" message={t('The selection queue is paused. Running work may finish; no next selection is admitted.')}/>:null}
    <div className="manual-selection-list">{active.map(renderSelection)}</div>
    {status&&!active.length?<Typography.Paragraph type="secondary">{t('No active selections.')}</Typography.Paragraph>:null}
    {history.length?<details className="manual-selection-history" open={historyOpen} onToggle={event=>setHistoryOpen(event.currentTarget.open)}>
      <summary>{t('History ({count})',{count:history.length.toLocaleString(dateLocale)})}</summary>
      {historyOpen?<div className="manual-selection-list">{history.map(renderSelection)}</div>:null}
    </details>:null}
    {notice?<Alert type="success" closable onClose={()=>setNotice(undefined)} message={notice}/>:null}
    {error?<Alert type="error" closable onClose={()=>setError(undefined)} message={tm(error)}/>:null}
  </section>;
}
