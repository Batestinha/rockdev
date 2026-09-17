import {useMemo,useState} from 'react';
import {Alert,Button,Space,Switch,Typography} from 'antd';
import type {DiscoveryProgress} from '@topomare/rockdev-contracts';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {scanFailure} from './discovery-progress.js';

export type SelectedScanCell={id:string;x:number;y:number};
const cellStatus={WAITING_DATA:'Waiting for source data',QUEUED:'Next in queue',RUNNING:'Scanning',COMPLETED:'Completed',
  SKIPPED:'Skipped',NO_DATA:'No usable data',NEEDS_ATTENTION:'Source acquisition needs attention'} as const;
export function DiscoveryScanControls({progress,online,selecting,cells,onSelecting,onClear,onRefresh,onLocate}:
  {progress:DiscoveryProgress;online:boolean;selecting:boolean;cells:SelectedScanCell[];onSelecting:(value:boolean)=>void;
    onClear:()=>void;onRefresh:()=>void;onLocate:(center:[number,number])=>void}) {
  const [busy,setBusy]=useState(false),[error,setError]=useState<string>(),[notice,setNotice]=useState<string>();
  const selection=cells.map(c=>`${c.x}:${c.y}`).join(';');
  const requestId=useMemo(()=>crypto.randomUUID(),[selection]);
  const send=async(path:string,body:unknown,success:()=>void)=>{
    setBusy(true);setError(undefined);try{
      const r=await apiRequest(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
      if(!r.ok)throw Error(`Could not update scanning (${r.status}). Your selection is retained.`);
      success();onRefresh();
    }catch(e){setError(e instanceof Error?e.message:'Could not update scanning');}finally{setBusy(false);}
  };
  const control=(body:unknown)=>void send('/v5/rockdev/detector/scanning/control',body,()=>setNotice(undefined));
  return <section aria-label="Scan controls" className="discovery-progress-card discovery-scan-controls">
    <Space wrap><Button disabled={!online||busy} onClick={()=>control({paused:!progress.paused})}>{progress.paused?'Resume scanning':'Pause scanning'}</Button>
      <Button disabled={!online||busy} type={selecting?'primary':'default'} onClick={()=>onSelecting(!selecting)}>{selecting?'Finish selecting':'Select scan cells'}</Button></Space>
    <div className="map-tool-toggle"><Typography.Text>Automatic scanning</Typography.Text>
      <Switch aria-label="Automatic scanning" checked={progress.automaticScanning} disabled={!online||busy} onChange={automaticScanning=>control({automaticScanning})}/></div>
    <Typography.Text type="secondary">{progress.paused?'All scanning is paused. Selections remain queued until you resume.':progress.automaticScanning?
      'Selected cells run next; the automatic queue continues afterward.':'Only requested cells will scan. Work already running may finish.'}</Typography.Text>
    {selecting?<Typography.Paragraph>Select up to 100 cells of 512 m. Click to select or deselect. Yellow outlines show your selection. Zoom in when the grid shows larger summaries.</Typography.Paragraph>:null}
    {cells.length?<Space wrap><Button type="primary" disabled={!online||busy} loading={busy} onClick={()=>void send('/v5/rockdev/detector/scanning/cells',
      {requestId,cells:cells.map(({x,y})=>({x,y}))},()=>{onClear();onSelecting(false);setNotice('Selection submitted. Requested cells take the next available worker slots; missing source data is acquired first.');})}>
      Scan {cells.length} selected {cells.length===1?'cell':'cells'} next</Button><Button disabled={busy} onClick={onClear}>Clear selection</Button></Space>:null}
    {notice?<Alert type="success" message={notice} closable onClose={()=>setNotice(undefined)}/>:null}
    {error?<Alert type="error" message={error}/>:null}
    {progress.manualCells.length?<details><summary>Requested cells ({progress.manualCells.filter(c=>['WAITING_DATA','QUEUED','RUNNING'].includes(c.state)).length} pending)</summary>
      {progress.manualCells.map(cell=><div className="discovery-work-row" key={`${cell.x}:${cell.y}`}>
        <div>Cell {cell.x}, {cell.y} · {cellStatus[cell.state]}</div>{cell.reason?<div>{scanFailure(cell.reason)}</div>:null}
        <Button size="small" onClick={()=>onLocate(cell.center)}>Locate</Button></div>)}</details>:null}
  </section>;
}
