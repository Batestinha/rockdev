import {useLanguage} from './language.js';
import {useEffect,useMemo,useState} from 'react';
import {Alert,Button,Space,Switch,Typography,Segmented,Progress,Select} from 'antd';
import type {DiscoveryProgress,PrioritySelectedCell,ScanningPlanStatus} from '@topomare/rockdev-contracts';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {scanFailure} from './discovery-progress.js';

import type {usePrioritySelection,ManualSelectionEdit} from './use-priority-selection.js';
  const cellStatus={WAITING_DATA:'Waiting for source data',QUEUED:'Queued',RUNNING:'Scanning',WAITING_PUBLICATION:'Scanned · awaiting publication',PUBLISHING:'Publishing layers',READY:'Ready',
  SKIPPED:'Skipped',NO_DATA:'No usable data',NEEDS_ATTENTION:'Needs attention'} as const;
export function DiscoveryScanControls({progress,online,selecting,cells,selection,onSelecting,onClear,onRefresh,onLocate,scanningPlanActive=false,manualPauseDefault=true,executionId,manualBatches=[],planStages=[],manualEdit,onCancelEdit,onRefreshEdit}:
  {manualEdit?:ManualSelectionEdit;onCancelEdit?:()=>void;onRefreshEdit?:()=>Promise<void>;executionId?:string;manualBatches?:ScanningPlanStatus['manualBatches'];planStages?:{id:string;name:string;parentId:string|null}[];scanningPlanActive?:boolean;manualPauseDefault?:boolean;progress:DiscoveryProgress;online:boolean;selecting:boolean;cells:PrioritySelectedCell[];selection:ReturnType<typeof usePrioritySelection>;onSelecting:(value:boolean)=>void;
    onClear:()=>void;onRefresh:()=>void;onLocate:(center:[number,number])=>void}) {
  const {t,dateLocale,tm}=useLanguage();
  const [busy,setBusy]=useState(false),[error,setError]=useState<string>(),[notice,setNotice]=useState<string>();
  const [pauseAfterCompletion,setPauseAfterCompletion]=useState(manualPauseDefault);
  const [afterStageId,setAfterStageId]=useState<string|null|undefined>();
  const [skipReason,setSkipReason]=useState('');
  const [skipTarget,setSkipTarget]=useState('automatic');
  useEffect(()=>setPauseAfterCompletion(manualEdit?.pauseAfterCompletion??manualPauseDefault),[manualPauseDefault,manualEdit?.manualRequestId]);
  useEffect(()=>{if(manualEdit){setNotice(undefined);setError(undefined);}},[manualEdit?.manualRequestId]);
  const selectionKey=cells.map(c=>`${c.x}:${c.y}`).join(';');
  const requestId=useMemo(()=>crypto.randomUUID(),[selectionKey,pauseAfterCompletion,afterStageId,manualEdit]);
  const send=async(path:string,body:unknown,success:()=>void)=>{
    setBusy(true);setError(undefined);try{
      const r=await apiRequest(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
      if(!r.ok){const failure=await r.json().catch(()=>null);throw Error(failure?.message??`Could not update scanning (${r.status}). Your selection is retained.`);}
      success();onRefresh();
    }catch(e){setError(e instanceof Error?e.message:'Could not update scanning');}finally{setBusy(false);}
  };
  const control=(body:unknown)=>void send('/v5/rockdev/detector/scanning/control',body,()=>setNotice(undefined));
  return <section aria-label={t("Scan controls")} className="discovery-progress-card discovery-scan-controls">
    {manualEdit?<Alert type="info" message={t('Editing manual selection')} description={t('Add or remove cells on the map, then save. Its queue position and completed work are preserved.')} action={<Button disabled={busy} onClick={onCancelEdit}>{t('Cancel edit')}</Button>}/>:null}
    <Space wrap><Button disabled={!online||busy} onClick={()=>control({paused:!progress.paused})}>{progress.paused ? t("Clear global processing stop") : t("Stop all processing")}</Button>
      <Button disabled={!online||busy} type={selecting?'primary':'default'} onClick={()=>onSelecting(!selecting)}>{selecting ? t("Finish selecting") : t("Select priority cells")}</Button></Space>
    <div className="map-tool-toggle"><Typography.Text>{t("Automatic scanning")}</Typography.Text>
      <Switch aria-label={t("Automatic scanning")} checked={progress.automaticScanning} disabled={!online||busy} onChange={automaticScanning=>control({automaticScanning})}/></div>
    <Typography.Text type="secondary">{progress.paused ? t("All scanning is paused. Selections remain queued until you resume.") : progress.automaticScanning ? t("Manual selections follow their position in the scanning plan. The current job can finish.") : t("Only requested cells will scan. Work already running may finish.")}</Typography.Text>
    {selecting?<Typography.Paragraph>{t("Click selects one cell; Ctrl/Cmd-click toggles cells. Drag a rectangle to select several. Shift adds, Alt removes, Space-drag pans, and Escape cancels the drag. Yellow outlines show your selection.")}</Typography.Paragraph>:null}
    {selecting?<><Segmented aria-label={t("Selection operation")} options={[{label:t("Replace"),value:'REPLACE'},{label:t("Add"),value:'ADD'},{label:t("Remove"),value:'REMOVE'}]} value={selection.mode} onChange={v=>selection.setMode(v as 'REPLACE'|'ADD'|'REMOVE')}/>
      <div role="status">{t("{value1}{value2} selected · maximum 100 pending cells{value3}", {value1: selection.count!==undefined ? t("{value1} cells in rectangle · ", {value1: selection.count}) : '', value2: cells.length, value3: selection.busy ? t(" · Resolving grid…") : ''})}</div>
      <Button disabled={!selection.canUndo||busy} onClick={selection.undo}>{t("Undo selection")}</Button></>:null}
    {selection.error?<Alert type="error" message={tm(selection.error)}/>:null}
    {cells.length&&!selection.preview?<div>{t("Checking source data and publication readiness…")}</div>:null}
    {selection.preview?<div className="priority-selection-summary">{(['DOWNLOAD','SCAN','PUBLICATION','READY','EXCLUDED','ATTENTION'] as const).map(need=>{
      const label={DOWNLOAD:'Need downloads',SCAN:'Need scans',PUBLICATION:'Need publication',READY:'Already ready',EXCLUDED:'Skipped / no usable data',ATTENTION:'Need attention'}[need];
      return <div key={need}>{t(label)}: {selection.preview!.cells.filter(c=>c.needs===need).length}</div>;})}
      <div>{t("{value1} pending + {value2} new / 100", {value1: selection.preview.pending, value2: selection.preview.additional})}</div>
      {!selection.preview.canSubmit?<Alert type="warning" message={t("This selection exceeds the pending limit. Remove cells or wait for publication to finish.")}/>:null}</div>:null}
    {cells.length&&scanningPlanActive?<>{!manualEdit?<label>{t('Position in scan plan')}<Select aria-label={t('Position in scan plan')} value={afterStageId===undefined?'default':afterStageId??'first'}
      options={[{value:'default',label:t('Plan default')},{value:'first',label:t('First')},...planStages.filter(s=>s.parentId===null).map(s=>({value:s.id,label:t('After {value1}',{value1:s.name})}))]}
      onChange={id=>setAfterStageId(id==='default'?undefined:id==='first'?null:id)}/></label>:null}
      <label>{t("Pause automatic progression after this batch ")}<Switch aria-label={t("Pause after manual batch")} checked={pauseAfterCompletion} onChange={setPauseAfterCompletion}/></label></>:null}
    {cells.length?<Space wrap><Button type="primary" disabled={!online||busy||selection.busy||!selection.preview?.canSubmit} loading={busy} onClick={()=>void send(scanningPlanActive?'/v1/rockdev/scanning-plan/manual':'/v5/rockdev/detector/scanning/cells',
      {requestId,cells:cells.map(({x,y})=>({x,y})),...(manualEdit?{action:'EDIT',manualRequestId:manualEdit.manualRequestId,expectedRevision:manualEdit.expectedRevision,expectedGeneration:manualEdit.expectedGeneration,pauseAfterCompletion}:scanningPlanActive?{pauseAfterCompletion,...(afterStageId!==undefined?{afterStageId}:{})}:{})},()=>{
        if(manualEdit){onCancelEdit?.();setNotice('Selection updated in the same queue position. Completed work is preserved.');}
        else{onClear();setNotice('Selection added to the scanning plan. Its status and order are shown below.');}
        onSelecting(false);setAfterStageId(undefined);
      })}>{manualEdit?t('Save selection changes'):t("Prioritise {value1} selected {value2}", {value1: cells.length, value2: cells.length===1 ? t("cell") : t("cells")})}</Button><Button disabled={busy} onClick={onClear}>{t("Clear selection")}</Button></Space>:null}
    {manualEdit&&!cells.length?<small>{t('Select at least one cell to save, or use Remove selection in the plan to withdraw the whole batch.')}</small>:null}
    {notice?<Alert type="success" message={tm(notice)} closable onClose={()=>setNotice(undefined)}/>:null}
    {executionId&&cells.length&&!manualEdit?<details><summary>{t("Administrative skip of selected cells")}</summary>
      <p>{t("Choose the automatic plan or an open manual batch containing these cells, and record the reason for resolving them.")}</p>
      <Select aria-label={t("Skip in plan or manual batch")} value={skipTarget} onChange={setSkipTarget} options={[
        {value:'automatic',label:t("Automatic plan")},...manualBatches.filter(b=>!b.completedAt).map(b=>({value:b.id,label:t("Manual batch · {value1} · {value2}/{value3}", {value1: new Date(b.createdAt).toLocaleString(dateLocale), value2: b.resolved, value3: b.total})}))]}/>
      <textarea aria-label={t("Administrative skip reason")} value={skipReason} maxLength={1000} onChange={e=>setSkipReason(e.target.value)}/>
      <Button danger disabled={!online||busy||skipReason.trim().length<10} onClick={()=>void send('/v1/rockdev/scanning-plan/skips',{
        requestId:crypto.randomUUID(),...(skipTarget==='automatic'?{executionId}:{manualRequestId:skipTarget}),cells:cells.map(({x,y})=>({x,y})),reason:skipReason,
      },()=>{setSkipReason('');onClear();setNotice('Administrative skips recorded with your reason.');})}>{t("Record skips")}</Button>
    </details>:null}
    {error?<Alert type="error" message={tm(error)} action={manualEdit&&onRefreshEdit?<Button disabled={busy||!online} onClick={()=>{
      setBusy(true);void onRefreshEdit().then(()=>setError(undefined)).catch(e=>setError(e instanceof Error?e.message:'Could not refresh the scanning plan')).finally(()=>setBusy(false));
    }}>{t('Refresh edit')}</Button>:null}/>:null}
    {progress.manualCells.length?<details><summary>{t("Requested cells ({value1} pending)", {value1: progress.manualCells.filter(c=>['WAITING_DATA','QUEUED','RUNNING','WAITING_PUBLICATION','PUBLISHING','NEEDS_ATTENTION'].includes(c.state)).length})}</summary>
      {progress.manualCells.map(cell=><div className="discovery-work-row" key={`${cell.x}:${cell.y}`}>
        <div>{t("Cell {value1}, {value2} · {value3}", {value1: cell.x, value2: cell.y, value3: t(cellStatus[cell.state])})}</div>{cell.reason?<div>{t(scanFailure(cell.reason))}</div>:null}
        {cell.status?.publicationTotal?<><Progress percent={Math.round(cell.status.published/cell.status.publicationTotal*100)} size="small" showInfo={false}/><small>{t("{value1} / {value2} layer publications ready", {value1: cell.status.published, value2: cell.status.publicationTotal})}</small></>:null}
        {cell.status?.retryAt?<div>{t("Retry after {value1}", {value1: new Date(cell.status.retryAt).toLocaleTimeString(dateLocale)})}</div>:null}
        <Button size="small" onClick={()=>onLocate(cell.center)}>{t("Locate")}</Button></div>)}</details>:null}
  </section>;
}
