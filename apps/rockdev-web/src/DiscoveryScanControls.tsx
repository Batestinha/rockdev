import {useEffect,useMemo,useState} from 'react';
import {Alert,Button,Space,Switch,Typography,Segmented,Progress,Select} from 'antd';
import type {DiscoveryProgress,PrioritySelectedCell,ScanningPlanStatus} from '@topomare/rockdev-contracts';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {scanFailure} from './discovery-progress.js';

import type {usePrioritySelection} from './use-priority-selection.js';
  const cellStatus={WAITING_DATA:'Waiting for source data',QUEUED:'Queued',RUNNING:'Scanning',WAITING_PUBLICATION:'Scanned · awaiting publication',PUBLISHING:'Publishing layers',READY:'Ready',
  SKIPPED:'Skipped',NO_DATA:'No usable data',NEEDS_ATTENTION:'Needs attention'} as const;
export function DiscoveryScanControls({progress,online,selecting,cells,selection,onSelecting,onClear,onRefresh,onLocate,scanningPlanActive=false,manualPauseDefault=true,executionId,manualBatches=[]}:
  {executionId?:string;manualBatches?:ScanningPlanStatus['manualBatches'];scanningPlanActive?:boolean;manualPauseDefault?:boolean;progress:DiscoveryProgress;online:boolean;selecting:boolean;cells:PrioritySelectedCell[];selection:ReturnType<typeof usePrioritySelection>;onSelecting:(value:boolean)=>void;
    onClear:()=>void;onRefresh:()=>void;onLocate:(center:[number,number])=>void}) {
  const [busy,setBusy]=useState(false),[error,setError]=useState<string>(),[notice,setNotice]=useState<string>();
  const [pauseAfterCompletion,setPauseAfterCompletion]=useState(manualPauseDefault);
  const [skipReason,setSkipReason]=useState('');
  const [skipTarget,setSkipTarget]=useState('automatic');
  useEffect(()=>setPauseAfterCompletion(manualPauseDefault),[manualPauseDefault]);
  const selectionKey=cells.map(c=>`${c.x}:${c.y}`).join(';');
  const requestId=useMemo(()=>crypto.randomUUID(),[selectionKey,pauseAfterCompletion]);
  const send=async(path:string,body:unknown,success:()=>void)=>{
    setBusy(true);setError(undefined);try{
      const r=await apiRequest(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
      if(!r.ok)throw Error(`Could not update scanning (${r.status}). Your selection is retained.`);
      success();onRefresh();
    }catch(e){setError(e instanceof Error?e.message:'Could not update scanning');}finally{setBusy(false);}
  };
  const control=(body:unknown)=>void send('/v5/rockdev/detector/scanning/control',body,()=>setNotice(undefined));
  return <section aria-label="Scan controls" className="discovery-progress-card discovery-scan-controls">
    <Space wrap><Button disabled={!online||busy} onClick={()=>control({paused:!progress.paused})}>{progress.paused?'Clear global processing stop':'Stop all processing'}</Button>
      <Button disabled={!online||busy} type={selecting?'primary':'default'} onClick={()=>onSelecting(!selecting)}>{selecting?'Finish selecting':'Select priority cells'}</Button></Space>
    <div className="map-tool-toggle"><Typography.Text>Automatic scanning</Typography.Text>
      <Switch aria-label="Automatic scanning" checked={progress.automaticScanning} disabled={!online||busy} onChange={automaticScanning=>control({automaticScanning})}/></div>
    <Typography.Text type="secondary">{progress.paused?'All scanning is paused. Selections remain queued until you resume.':progress.automaticScanning?
      'Selected cells run after the current job. Stage and batch completion pauses control automatic progression.':'Only requested cells will scan. Work already running may finish.'}</Typography.Text>
    {selecting?<Typography.Paragraph>Click selects one cell; Ctrl/Cmd-click toggles cells. Drag a rectangle to select several. Shift adds, Alt removes, Space-drag pans, and Escape cancels the drag. Yellow outlines show your selection.</Typography.Paragraph>:null}
    {selecting?<><Segmented aria-label="Selection operation" options={[{label:'Replace',value:'REPLACE'},{label:'Add',value:'ADD'},{label:'Remove',value:'REMOVE'}]} value={selection.mode} onChange={v=>selection.setMode(v as 'REPLACE'|'ADD'|'REMOVE')}/>
      <div role="status">{selection.count!==undefined?`${selection.count} cells in rectangle · `:''}{cells.length} selected · maximum 100 pending cells{selection.busy?' · Resolving grid…':''}</div>
      <Button disabled={!selection.canUndo||busy} onClick={selection.undo}>Undo selection</Button></>:null}
    {selection.error?<Alert type="error" message={selection.error}/>:null}
    {cells.length&&!selection.preview?<div>Checking source data and publication readiness…</div>:null}
    {selection.preview?<div className="priority-selection-summary">{(['DOWNLOAD','SCAN','PUBLICATION','READY','EXCLUDED','ATTENTION'] as const).map(need=>{
      const label={DOWNLOAD:'Need downloads',SCAN:'Need scans',PUBLICATION:'Need publication',READY:'Already ready',EXCLUDED:'Skipped / no usable data',ATTENTION:'Need attention'}[need];
      return <div key={need}>{label}: {selection.preview!.cells.filter(c=>c.needs===need).length}</div>;})}
      <div>{selection.preview.pending} pending + {selection.preview.additional} new / 100</div>
      {!selection.preview.canSubmit?<Alert type="warning" message="This selection exceeds the pending limit. Remove cells or wait for publication to finish."/>:null}</div>:null}
    {cells.length&&scanningPlanActive?<label>Pause automatic progression after this batch <Switch aria-label="Pause after manual batch" checked={pauseAfterCompletion} onChange={setPauseAfterCompletion}/></label>:null}
    {cells.length?<Space wrap><Button type="primary" disabled={!online||busy||selection.busy||!selection.preview?.canSubmit} loading={busy} onClick={()=>void send(scanningPlanActive?'/v1/rockdev/scanning-plan/manual':'/v5/rockdev/detector/scanning/cells',
      {requestId,cells:cells.map(({x,y})=>({x,y})),...(scanningPlanActive?{pauseAfterCompletion}:{})},()=>{onClear();onSelecting(false);setNotice('Selection submitted. Priority follows these cells through downloads, scanning and publication. Existing outputs are reused.');})}>
      Prioritise {cells.length} selected {cells.length===1?'cell':'cells'}</Button><Button disabled={busy} onClick={onClear}>Clear selection</Button></Space>:null}
    {notice?<Alert type="success" message={notice} closable onClose={()=>setNotice(undefined)}/>:null}
    {executionId&&cells.length?<details><summary>Administrative skip of selected cells</summary>
      <p>Choose the automatic plan or an open manual batch containing these cells, and record the reason for resolving them.</p>
      <Select aria-label="Skip in plan or manual batch" value={skipTarget} onChange={setSkipTarget} options={[
        {value:'automatic',label:'Automatic plan'},...manualBatches.filter(b=>!b.completedAt).map(b=>({value:b.id,label:`Manual batch · ${new Date(b.createdAt).toLocaleString()} · ${b.resolved}/${b.total}`}))]}/>
      <textarea aria-label="Administrative skip reason" value={skipReason} maxLength={1000} onChange={e=>setSkipReason(e.target.value)}/>
      <Button danger disabled={!online||busy||skipReason.trim().length<10} onClick={()=>void send('/v1/rockdev/scanning-plan/skips',{
        requestId:crypto.randomUUID(),...(skipTarget==='automatic'?{executionId}:{manualRequestId:skipTarget}),cells:cells.map(({x,y})=>({x,y})),reason:skipReason,
      },()=>{setSkipReason('');onClear();setNotice('Administrative skips recorded with your reason.');})}>Record skips</Button>
    </details>:null}
    {error?<Alert type="error" message={error}/>:null}
    {progress.manualCells.length?<details><summary>Requested cells ({progress.manualCells.filter(c=>['WAITING_DATA','QUEUED','RUNNING','WAITING_PUBLICATION','PUBLISHING','NEEDS_ATTENTION'].includes(c.state)).length} pending)</summary>
      {progress.manualCells.map(cell=><div className="discovery-work-row" key={`${cell.x}:${cell.y}`}>
        <div>Cell {cell.x}, {cell.y} · {cellStatus[cell.state]}</div>{cell.reason?<div>{scanFailure(cell.reason)}</div>:null}
        {cell.status?.publicationTotal?<><Progress percent={Math.round(cell.status.published/cell.status.publicationTotal*100)} size="small" showInfo={false}/><small>{cell.status.published} / {cell.status.publicationTotal} layer publications ready</small></>:null}
        {cell.status?.retryAt?<div>Retry after {new Date(cell.status.retryAt).toLocaleTimeString()}</div>:null}
        <Button size="small" onClick={()=>onLocate(cell.center)}>Locate</Button></div>)}</details>:null}
  </section>;
}
