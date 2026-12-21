import { ActionMenu, Alert, Button, Checkbox, ComboBox, ConfirmationDialog, Heading, Input, InputNumber, Space } from "@topomare/ui";
import {useCallback,useEffect,useMemo,useRef,useState} from 'react';

import type {ScanningSelection,ScanningSelectionCommand} from '@topomare/rockdev-contracts';
import type {usePrioritySelection} from './use-priority-selection.js';
import {useLanguage} from './language.js';
import {readScanRequest,useScanEditorNavigation} from './DiscoveryNavigation.js';
import {OverlayObjectPicker,type OverlayPickerContext} from './OverlayObjectPicker.js';
import {ScanCellSelectionTools} from './ScanCellSelectionTools.js';
import {commandScanningSelection,controlScanningSelectionQueue,loadScanningSelections,orderScanningSelections} from './scanning-selections-api.js';

type Props={online:boolean;canAdmin:boolean;active?:boolean;selecting:boolean;selection:ReturnType<typeof usePrioritySelection>;onSelecting:(value:boolean)=>void;onChanged:()=>void;objects?:OverlayPickerContext;onEditorClose?:()=>void};
const stateLabel:Record<ScanningSelection['state'],string>={DRAFT:'Draft',QUEUED:'Queued',PAUSED:'Paused',CANCELLED:'Cancelled',COMPLETED:'Completed'};
const queueOrder=(a:ScanningSelection,b:ScanningSelection)=>Number(a.kind==='MAINTENANCE')-Number(b.kind==='MAINTENANCE')||(a.queuePosition??0)-(b.queuePosition??0)||a.id.localeCompare(b.id);

export function ManualScanningSelectionsPanel({online,canAdmin,active=true,selecting,selection,onSelecting,onChanged,objects,onEditorClose}:Props){
  const {t,tm,dateLocale}=useLanguage();
  const [linkedRequest,setLinkedRequest]=useState(()=>readScanRequest(new URL(location.href)));
  const focusedRequest=useRef<string|undefined>(undefined);
  useEffect(()=>{const pop=()=>{focusedRequest.current=undefined;setLinkedRequest(readScanRequest(new URL(location.href)));};window.addEventListener('popstate',pop);return()=>window.removeEventListener('popstate',pop);},[]);
  const [status,setStatus]=useState<Awaited<ReturnType<typeof loadScanningSelections>>>();
  const [error,setError]=useState<string>(),[notice,setNotice]=useState<string>(),[busy,setBusy]=useState(false);
  const [name,setName]=useState(''),[kind,setKind]=useState<'FRESH'|'MAINTENANCE'>('FRESH'),[pauseAfter,setPauseAfter]=useState(false);
  const [editing,setEditing]=useState<ScanningSelection>();
  const [step,setStep]=useScanEditorNavigation(active);
  const [bounds,setBounds]=useState<[number|null,number|null,number|null,number|null]>([null,null,null,null]);
  const [cancelTarget,setCancelTarget]=useState<ScanningSelection>();
  const [notQueued,setNotQueued]=useState(false);
  const [pendingDatasetCells,setPendingDatasetCells]=useState<number>();
  const [pickerGeneration,setPickerGeneration]=useState(0);
  const clearArea=()=>{selection.clear();setPendingDatasetCells(undefined);setPickerGeneration(value=>value+1);};
  const extent=useMemo(()=>{let w=Infinity,s=Infinity,e=-Infinity,n=-Infinity;for(const cell of selection.cells)for(const polygon of cell.geometry.type==='Polygon'?[cell.geometry.coordinates]:cell.geometry.coordinates)for(const ring of polygon)for(const [x,y] of ring){w=Math.min(w,x);e=Math.max(e,x);s=Math.min(s,y);n=Math.max(n,y);}return Number.isFinite(w)?[w,s,e,n].map(v=>v.toFixed(4)).join(', '):'';},[selection.cells]);
  const commands=useRef(new Map<string,ScanningSelectionCommand>()),editor=useRef(editing);editor.current=editing;
  const mounted=useRef(true),running=useRef(false),refreshSequence=useRef(0);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;refreshSequence.current++;};},[]);
  const refresh=useCallback(async(signal?:AbortSignal)=>{
    const sequence=++refreshSequence.current,next=await loadScanningSelections(signal);
    if(mounted.current&&!signal?.aborted&&sequence===refreshSequence.current)setStatus(next);
  },[]);
  useEffect(()=>{
    if(!active||!online||!canAdmin)return;const controller=new AbortController();let loading=false;
    const load=async()=>{if(loading||running.current||document.visibilityState==='hidden')return;loading=true;
      try{await refresh(controller.signal);}catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Could not load manual selections');}finally{loading=false;}};
    void load();const timer=setInterval(()=>void load(),15_000),returned=()=>void load();document.addEventListener('visibilitychange',returned);
    return()=>{controller.abort();clearInterval(timer);document.removeEventListener('visibilitychange',returned);};
  },[active,online,canAdmin,refresh]);
  useEffect(()=>{
    if(!active||!status||!linkedRequest||focusedRequest.current===linkedRequest)return;
    const row=document.querySelector<HTMLElement>(`[data-scan-request="${linkedRequest}"]`);
    if(!row)return;focusedRequest.current=linkedRequest;
    const disclosure=row.closest('details');if(disclosure)disclosure.open=true;
    row.scrollIntoView({block:'nearest'});row.focus({preventScroll:true});
  },[active,status,linkedRequest]);
  const queued=(status?.items??[]).filter(item=>['QUEUED','PAUSED'].includes(item.state)).sort(queueOrder);
  const drafts=(status?.items??[]).filter(item=>item.state==='DRAFT');
  const history=(status?.items??[]).filter(item=>['CANCELLED','COMPLETED'].includes(item.state)).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)||a.id.localeCompare(b.id));
  const run=async(work:()=>Promise<unknown>)=>{
    if(!online||!canAdmin||running.current)return;running.current=true;setBusy(true);setError(undefined);setNotice(undefined);
    try{await work();if(mounted.current){await refresh();onChanged();}}
    catch(e){if(mounted.current)setError(e instanceof Error?e.message:'Could not update manual scanning');}
    finally{running.current=false;if(mounted.current)setBusy(false);}
  };
  // Preserve each exact command through a lost response, including CREATE and QUEUE.
  const command=async(value:ScanningSelectionCommand)=>{
    const binding=JSON.stringify({...value,requestId:undefined});
    const saved=commands.current.get(binding)??value;commands.current.set(binding,saved);
    return commandScanningSelection(saved);
  };
  const keep=(item:ScanningSelection)=>{editor.current=item;setEditing(item);return item;};
  const resetEditor=()=>{editor.current=undefined;setEditing(undefined);clearArea();onSelecting(false);objects?.onPicking(false);
    setName('');setKind('FRESH');setPauseAfter(false);setStep('CLOSED');setNotQueued(false);commands.current.clear();onEditorClose?.();};
  const saveDraft=async(fallbackName?:string)=>{
    let item=editor.current;
    if(!item){
      const key='create-identity',pending=commands.current.get(key);
      const identity=pending?.selectionId??crypto.randomUUID();
      const create:ScanningSelectionCommand={action:'CREATE',requestId:pending?.requestId??crypto.randomUUID(),selectionId:identity,
        name:name.trim()||fallbackName||t('New scan'),kind,filters:{geology:true,settlements:true},pauseAfterCompletion:pauseAfter};
      // If a previous create might have reached the server, resolve it first.
      if(!pending)commands.current.set(key,create);
      item=keep((await commandScanningSelection(pending??create)).selection);
    }
    const saved=await command({action:'REPLACE_CELLS',requestId:crypto.randomUUID(),selectionId:item.id,expectedRevision:item.revision,
      cells:selection.cells.map(({x,y})=>({x,y})),name:name.trim()||fallbackName||item.name,
      filters:{geology:true,settlements:true},pauseAfterCompletion:pauseAfter});
    return keep(saved.selection);
  };
  const save=(queue:boolean)=>void run(async()=>{
    const item=await saveDraft();
    if(queue&&item.state==='DRAFT'){setNotQueued(true);await command({action:'QUEUE',requestId:crypto.randomUUID(),selectionId:item.id,expectedRevision:item.revision});}
    setNotice(t(item.state!=='DRAFT'?'Scan updated.':queue?'Scan queued.':'Draft saved.'));resetEditor();
  });
  const discard=()=>void run(async()=>{
    const pending=commands.current.get('create-identity');
    if(!editor.current&&pending){keep((await commandScanningSelection(pending)).selection);setNotice(t('Saved draft retained in Scans.'));}
    resetEditor();
  });
  const retryQueue=()=>void run(async()=>{
    const item=editor.current;if(!item)return;
    await command({action:'QUEUE',requestId:crypto.randomUUID(),selectionId:item.id,expectedRevision:item.revision});
    setNotice(t('Scan queued.'));resetEditor();
  });
  const mutate=(item:ScanningSelection,action:'QUEUE'|'PAUSE'|'RESUME'|'CANCEL')=>command({action,requestId:crypto.randomUUID(),selectionId:item.id,expectedRevision:item.revision});
  const editCells=(item:ScanningSelection,reviewOnly=false)=>void run(async()=>{
    if(!await selection.loadSelection(item.id,item.revision))return;keep(item);setName(item.name);setKind(item.kind);
    setPauseAfter(item.pauseAfterCompletion);setStep(reviewOnly?'REVIEW':'AREA');setNotQueued(false);
  });
  const move=(item:ScanningSelection,delta:number)=>void run(async()=>{
    if(!status)return;const ids=queued.map(row=>row.id),from=ids.indexOf(item.id),to=from+delta;
    if(from<0||to<0||to>=ids.length||queued[to]!.kind!==item.kind)return;
    [ids[from],ids[to]]=[ids[to]!,ids[from]!];await orderScanningSelections(status.queueGeneration,ids);
  });
  const disabled=!online||busy;
  const review=()=>{onSelecting(false);objects?.onPicking(false);setStep('REVIEW');};
  const row=(item:ScanningSelection)=><article key={item.id} data-scan-request={item.id} tabIndex={-1} aria-label={item.name} className="discovery-work-row">
    <strong>{item.name}</strong><span>{t(stateLabel[item.state])} · {t(item.kind==='FRESH'?'Fresh':'Maintenance')} · {t('{count} cells',{count:item.cellCount.toLocaleString(dateLocale)})}</span>
    {item.state!=='DRAFT'?<small>{t('{done} of {total} cells resolved',{done:item.resolvedCount.toLocaleString(dateLocale),total:item.cellCount.toLocaleString(dateLocale)})}</small>:null}
    {item.preparing?<small role="status">{t('Preparing {done} of {total} cells',{done:item.preparedCount.toLocaleString(dateLocale),total:item.cellCount.toLocaleString(dateLocale)})}</small>:null}
    {!['CANCELLED','COMPLETED'].includes(item.state)?<Space wrap>
      <Button disabled={disabled||step!=='CLOSED'||item.state==='DRAFT'&&!item.cellCount} onClick={()=>item.state==='DRAFT'?editCells(item,true):void run(()=>mutate(item,item.state==='PAUSED'?'RESUME':'PAUSE'))}>{t(item.state==='DRAFT'?'Review':item.state==='PAUSED'?'Resume':'Pause')}</Button>
      <ActionMenu menuClassName="discovery-actions-menu" activation="click" actions={[
        {key:'edit',label:t('Edit cells'),disabled:step!=='CLOSED'},
        {key:'up',label:t('Up'),disabled:!queued.includes(item)||queued[queued.indexOf(item)-1]?.kind!==item.kind},
        {key:'down',label:t('Down'),disabled:!queued.includes(item)||queued[queued.indexOf(item)+1]?.kind!==item.kind},
        {key:'cancel',label:t('Cancel scan'),danger:true}]} onAction={(key)=>{if(key==='edit')editCells(item);else if(key==='cancel')setCancelTarget(item);else move(item,key==='up'?-1:1);}}>
        <Button disabled={disabled} aria-label={t('Actions for {name}',{name:item.name})}>{t('Actions')}</Button>
      </ActionMenu>
    </Space>:null}
  </article>;
  if(!canAdmin)return <p>{t('An administrator can create and manage scans.')}</p>;
  return <section className="discovery-progress-card manual-scanning-selections" aria-label={t('Scans')}>
    {linkedRequest&&status&&!status.items.some(item=>item.id===linkedRequest)?<Alert tone="info" title={t('This scan request is not available.')} />:null}
    <Space wrap><Button variant="primary" disabled={disabled||step!=='CLOSED'} onClick={()=>setStep('AREA')}>{t('New scan')}</Button>
      <Button disabled={disabled||!status} onClick={()=>status&&void run(()=>controlScanningSelectionQueue(status.queueGeneration,!status.queuePaused))}>{t(status?.queuePaused?'Resume queue':'Pause queue')}</Button></Space>
    {step!=='CLOSED'?<div className="manual-selection-editor" role="region" aria-label={t('Scan editor')}>
      <Heading level={4} tabIndex={-1}>{t(step==='AREA'?'Choose area':'Review scan')}</Heading>
      <label>{t('Selection name')}<Input value={name} maxLength={200} onChange={event=>setName(event.target.value)} disabled={busy} /></label>
      <label>{t('Selection kind')}<ComboBox value={kind} disabled={!!editing||commands.current.has('create-identity')||disabled} onChange={setKind} options={[{value:'FRESH',label:t('Fresh scan')},{value:'MAINTENANCE',label:t('Maintenance rescan')}]} /></label>
      <Checkbox checked={pauseAfter} disabled={busy} onChange={event=>setPauseAfter(event.target.checked)}>{t('Pause queue after completion')}</Checkbox>
      <p role="status">{pendingDatasetCells!==undefined?t('{count} dataset cells previewed · not yet added',{count:pendingDatasetCells.toLocaleString(dateLocale)}):t('{count} cells selected',{count:selection.cells.length.toLocaleString(dateLocale)})}{selection.busy?' · '+t('Loading cells…'):''}</p>
      {step==='AREA'?<>
        <Space wrap><Button disabled={disabled||selection.busy||pendingDatasetCells!==undefined} onClick={()=>onSelecting(!selecting)}>{t(selecting?'Done':'Select cells on map')}</Button>
          <Button disabled={!selection.canUndo||busy||selection.busy} onClick={selection.undo}>{t('Undo')}</Button>
          <Button disabled={busy||selection.busy} onClick={clearArea}>{t('Clear')}</Button></Space>
        {selecting?<><ScanCellSelectionTools mode={selection.mode} onMode={selection.setMode}/><p>{t('Tap or drag to select or deselect cells. Use Add or Remove to edit an area. Space-drag pans the map.')}</p></>:null}
        <details><summary>{t('Enter area bounds')}</summary><div className="discovery-bounds">
          {(['West longitude','South latitude','East longitude','North latitude'] as const).map((label,i)=><label key={label}>{t(label)}<InputNumber value={bounds[i]??null} min={i%2?-90:-180} max={i%2?90:180} onChange={v=>setBounds(old=>old.map((n,j)=>j===i?v:n) as typeof bounds)} /></label>)}
          <Button disabled={disabled||bounds.some(v=>v===null)||Number(bounds[0])>=Number(bounds[2])||Number(bounds[1])>=Number(bounds[3])} onClick={()=>{
            const [w,s,e,n]=bounds as [number,number,number,number];void selection.gesture({geometry:{geometry:{type:'Polygon',coordinates:[[[w,s],[e,s],[e,n],[w,n],[w,s]]]}},operation:'REPLACE',preview:false});
          }}>{t('Select bounds')}</Button></div></details>
        {objects?<OverlayObjectPicker key={pickerGeneration} {...objects} online={online&&active} disabled={disabled||selection.busy} drafts={editing?[editing]:[]} kind={kind} embedded onPendingCells={setPendingDatasetCells}
          createDraft={saveDraft} onDraftReady={async item=>{keep(item);setName(item.name);if(!await selection.loadSelection(item.id,item.revision))throw Error('Could not load the saved draft. Retry from Scans.');setPendingDatasetCells(undefined);onSelecting(true);}}
          onChanged={async()=>{await refresh();onChanged();}}/>:null}
        <Button variant="primary" disabled={disabled||selection.busy||!selection.cells.length||pendingDatasetCells!==undefined} onClick={review}>{t('Review scan')}</Button>
      </>:<>
        <p>{t('Selected extent: {extent}',{extent})}</p>
        <p>{t('Geology, settlements, sea and inland water are excluded during processing. Eligible land in partial cells is scanned.')}</p>
        <p>{t(pauseAfter?'Pause queue after completion':'The queue continues after this scan.')}</p>
        {selection.preview?<p>{t('Ready: {count}',{count:selection.preview.cells.filter(cell=>cell.needs==='READY').length})}</p>:null}
        <Space wrap><Button variant="primary" disabled={disabled||selection.busy||!selection.cells.length||notQueued} onClick={()=>save(true)}>{t(editing&&editing.state!=='DRAFT'?'Save changes':'Queue scan')}</Button>
          {!editing||editing.state==='DRAFT'?<Button disabled={disabled||selection.busy||notQueued} onClick={()=>save(false)}>{t('Save draft')}</Button>:null}
          <Button disabled={busy||notQueued} onClick={()=>setStep('AREA')}>{t('Back')}</Button></Space>
      </>}
      <Button destructive disabled={busy||!online&&commands.current.has('create-identity')} onClick={()=>{if(commands.current.has('create-identity')&&!editor.current)discard();else resetEditor();}}>{t(editing?'Discard changes':'Discard draft')}</Button>
    </div>:null}
    {notQueued?<Alert tone="warning" title={t('Draft saved; not queued')} action={<Button disabled={disabled} onClick={retryQueue}>{t('Retry queue')}</Button>} />:null}
    {selection.error?<Alert tone="error" title={tm(selection.error)} />:null}
    {status?.queuePaused?<Alert tone="info" title={t('The selection queue is paused. Running work may finish; no next selection is admitted.')} />:null}
    <Heading level={5}>{t('Queue')}</Heading>
    {queued.length?queued.map(row):<p>{t('No queued scans.')}</p>}
    {drafts.length?<details><summary>{t('Drafts')} ({drafts.length})</summary>{drafts.map(row)}</details>:null}
    {history.length?<details><summary>{t('History ({count})',{count:history.length.toLocaleString(dateLocale)})}</summary>{history.map(row)}</details>:null}
    {notice?<Alert tone="success" title={notice} />:null}{error?<Alert tone="error" title={tm(error)} />:null}
    <ConfirmationDialog open={!!cancelTarget} title={t('Cancel {name}?',{name:cancelTarget?.name??''})} onDismiss={()=>setCancelTarget(undefined)} cancelLabel={t('Keep scan')} confirm={{ busy: busy, label: t('Cancel scan'), onPress: ()=>cancelTarget&&void run(async()=>{await mutate(cancelTarget,'CANCEL');setCancelTarget(undefined);}) }}>
      <p>{t('Retained results and evidence remain available.')}</p>
    </ConfirmationDialog>
  </section>;
}
