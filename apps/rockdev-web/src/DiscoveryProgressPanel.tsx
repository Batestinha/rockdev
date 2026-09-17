import {WorkspacePanel} from './WorkspacePanel.js';
import {discoveryCoverageStage,type DiscoveryCoverageMode} from '@topomare/rockdev-contracts';
import {useState} from 'react';
import {Alert,Button,Segmented,Slider,Space,Switch,Tag,Typography} from 'antd';
import type {DiscoveryScanCoverage as DiscoveryCoverage,DiscoveryScanCoverageProperties as DiscoveryCoverageProperties,DiscoveryProgress} from '@topomare/rockdev-contracts';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {discoveryHeadline,scanAreaMessage,scanFailure,scanStages} from './discovery-progress.js';
import {ScanStatusSwatch} from './ScanStatusSwatch.js';
import {DownloadLifecycle} from './DownloadLifecycle.js';
import {LiveDetectionActivity} from './LiveDetectionActivity.js';

const date=(s:string|null)=>s?new Date(s).toLocaleString():'No completed progress yet';
const location=(c:[number,number]|null)=>c?`${c[1].toFixed(3)}, ${c[0].toFixed(3)}`:'Mainland';
function Counts({title,value}:{title:string;value:DiscoveryProgress['scans']}) {
  return <div><Typography.Text strong>{title}</Typography.Text><div>{value.running} running · {value.queued} queued · {value.completed} completed{value.retrying?` · ${value.retrying} waiting to retry`:''}{value.skipped?` · ${value.skipped} skipped`:''}{value.unavailable?` · ${value.unavailable} without usable data`:''}</div></div>;
}
function ScanOverview({value}:{value:DiscoveryProgress['scans']}) {
  return <div className="discovery-scan-overview" aria-label="Scan jobs by status">
    {(['SCANNED','SCANNING','QUEUED'] as const).map(stage=><div key={stage} className="discovery-scan-stat">
      <span><ScanStatusSwatch stage={stage}/>{scanStages[stage].label}</span>
      <strong>{value[stage==='SCANNED'?'completed':stage==='SCANNING'?'running':'queued'].toLocaleString()}</strong>
    </div>)}
  </div>;
}
function AreaCoverage({area}:{area:DiscoveryCoverageProperties}) {
  return <div className="scan-area-facts">{(['lidar','imagery'] as const).map(key=>{
    const facts=area.sourceCoverage[key],km=(value:number)=>`${(value/1e6).toFixed(3)} km²`;
    return <div key={key}><strong>{key==='lidar'?'LiDAR':'Imagery'}</strong>
      <div>Source checked: {km(facts.measuredAreaSquareMetres)} of {km(area.cellAreaSquareMetres)}</div>
      <div>Usable pixels: {facts.validAreaSquareMetres===null?'Unknown':km(facts.validAreaSquareMetres)}</div>
      <div>Processed: {facts.processedAreaSquareMetres===null?'Unknown':km(facts.processedAreaSquareMetres)}</div>
      {facts.measuredAreaSquareMetres<area.cellAreaSquareMetres?<small>Unmeasured area remains unknown.</small>:null}
    </div>;
  })}</div>;
}
export function DiscoveryProgressPanel({online,canAdmin,progress,coverage,error,stale,coverageUpdating,coverageVisible,onCoverageVisible,coverageStale,coverageMode,onCoverageMode,coverageOpacity,onCoverageOpacity,selected,onSelect,
  detailsOpen,onDetailsOpen,onLocate,onRefresh,visibleCandidates,filtered}:{online:boolean;canAdmin:boolean;progress:DiscoveryProgress|undefined;
  coverage:DiscoveryCoverage|undefined;error:string|undefined;stale:boolean;coverageUpdating?:boolean;coverageVisible:boolean;onCoverageVisible:(v:boolean)=>void;
  coverageStale:boolean;coverageMode:DiscoveryCoverageMode;onCoverageMode:(m:DiscoveryCoverageMode)=>void;coverageOpacity:number;onCoverageOpacity:(v:number)=>void;
  selected:DiscoveryCoverageProperties|undefined;onSelect:(v:DiscoveryCoverageProperties|undefined)=>void;detailsOpen:boolean;onDetailsOpen:(v:boolean)=>void;
  onLocate:(v:[number,number])=>void;onRefresh:()=>void;visibleCandidates:number;filtered:boolean}) {
  const [busy,setBusy]=useState(false),[actionError,setActionError]=useState<string>();
  const action=async(path:string,body:unknown,method='POST')=>{setBusy(true);try{
    const r=await apiRequest(path,{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    if(!r.ok)throw Error(`Could not update processing (${r.status})`);setActionError(undefined);onRefresh();
  }catch(e){setActionError(e instanceof Error?e.message:'Could not update processing');}finally{setBusy(false);}};
  const area=selected?(coverage?.features.find(f=>f.id===selected.id)?.properties??selected):coverage?.summary,active=progress?.active[0];
  const title=!progress?(online?'Checking discovery progress…':'Connect to load discovery progress'):stale?(online?'Discovery status is out of date':'Offline · last received status'):discoveryHeadline(progress);
  const open=()=>{onSelect(undefined);onDetailsOpen(true);};
  return <section className="discovery-progress-card" aria-label="Discovery progress">
    <Typography.Text strong>Discovery processing</Typography.Text>
    <div role="status" className="discovery-live-status"><span aria-hidden="true">{stale?'◷':active?'▶':progress?.paused?'Ⅱ':'○'}</span> {title}</div>
    <LiveDetectionActivity progress={progress} online={online} stale={stale} onLocate={onLocate}/>
    <DownloadLifecycle downloads={progress?.downloads} online={online} stale={stale} onLocate={onLocate}/>
    {progress?<><Typography.Text strong>Mainland · scan jobs</Typography.Text><ScanOverview value={progress.scans}/>
      {progress.scans.running===0?<Typography.Text>No prediction scan is running now.</Typography.Text>:null}
      <Typography.Text type="secondary">{progress.acquisition.downloading} downloading · {progress.acquisition.validating} verifying · {progress.acquisition.preparing} downloaded, awaiting scan setup</Typography.Text>
      {progress.scans.skipped||progress.scans.unavailable||progress.scans.retrying?<Typography.Text type="secondary">{progress.scans.skipped} skipped · {progress.scans.unavailable} without usable data · {progress.scans.retrying} waiting to retry</Typography.Text>:null}
      <Typography.Text type="secondary">Last progress: {date(progress.lastProgressAt)}</Typography.Text></>:null}
    {error?<Typography.Text type="warning">{error}</Typography.Text>:null}
    <Space wrap><Button size="small" onClick={open}>Details</Button>
      <Button size="small" disabled={!online} onClick={onRefresh}>Refresh</Button></Space>
    <div className="map-tool-toggle"><Typography.Text>Scan coverage</Typography.Text><Switch size="small" aria-label="Show scan coverage" checked={coverageVisible} onChange={onCoverageVisible}/></div>
    {coverageVisible?<><Segmented aria-label="Coverage source" value={coverageMode} onChange={onCoverageMode}
      options={[{value:'COMBINED',label:'Combined'},{value:'LIDAR',label:'LiDAR'},{value:'VISUAL',label:'Imagery'}]}/>
      <label>Coverage opacity<Slider min={0} max={100} value={Math.round(coverageOpacity*100)} onChange={v=>onCoverageOpacity(v/100)}/></label></>:null}
    <div className="discovery-view-status"><Typography.Text strong>{online?'This map view':'Downloaded coverage snapshot'}</Typography.Text>
      {!online&&coverage?<Typography.Paragraph type="secondary">Saved {date(coverage.generatedAt)} · covers the downloaded region. Live job status is unavailable.</Typography.Paragraph>:null}
      {coverageUpdating?<div role="status">Updating this view…</div>:coverage?.summary?<AreaCoverage area={coverage.summary}/>:<div>{!coverage?(coverageVisible?'Checking coverage…':'Coverage layer is off'):'No survey coverage here'}</div>}
      {coverage&&!coverageUpdating?<Typography.Text type="secondary">{scanAreaMessage(coverage.summary,visibleCandidates,filtered)}</Typography.Text>:null}
    </div>
    <WorkspacePanel title={selected?'Discovery in selected area':'Mainland discovery progress'} open={detailsOpen} onClose={()=>onDetailsOpen(false)}>
      <Space direction="vertical" size="middle" style={{width:'100%'}}>
        {stale?<Alert type="warning" message={title} description={`Last refreshed: ${date(progress?.generatedAt??null)}`}/>:null}
        {actionError?<Alert type="error" message={actionError}/>:null}
        {area?<><Typography.Title level={5}>{scanStages[discoveryCoverageStage(area,coverageMode)].symbol} {scanStages[discoveryCoverageStage(area,coverageMode)].label}</Typography.Title>
          <Space wrap>{area.paused?<Tag>Paused</Tag>:null}{area.updating?<Tag color="blue">Update queued or running</Tag>:null}
            {area.retrying?<Tag color="orange">{area.retrying} retry scheduled</Tag>:null}{area.needsAttention?<Tag color="red">Needs attention</Tag>:null}</Space>
          {coverageStale?<Alert type="warning" message="Coverage could not be refreshed. These are the last received cells."/>:null}
          <AreaCoverage area={area}/>
          <Typography.Paragraph>{scanAreaMessage(area)}</Typography.Paragraph>
          <Counts title="LiDAR jobs in this area" value={area.lidar}/><Counts title="Imagery jobs in this area" value={area.imagery}/>
          <Typography.Text type="secondary">Processed source areas may contain gaps. Scan completion does not establish boulder presence or climbing suitability.</Typography.Text>
          <Typography.Text>Latest completed scan: {date(area.lastCompletedAt)}</Typography.Text>
          {area.retryAt?<Typography.Text>Retry after {date(area.retryAt)}</Typography.Text>:null}
          {area.failureCode?<Alert type="warning" message={scanFailure(area.failureCode)} description={area.failureCode}/>:null}
          {selected?<Button onClick={()=>onLocate(area.center)}>Show area on map</Button>:null}</>:null}
        {progress?<><Counts title="Mainland · LiDAR" value={progress.lidar}/><Counts title="Mainland · Imagery" value={progress.imagery}/>
          <div><Typography.Text strong>Source acquisition</Typography.Text>
            <div>{progress.acquisition.registered} / {progress.acquisition.total} areas registered for discovery</div>
            <div>{progress.acquisition.awaiting} waiting for source data · {progress.acquisition.downloading} downloading · {progress.acquisition.validating} verifying · {progress.acquisition.preparing} downloaded, awaiting scan setup</div>
            <Typography.Paragraph type="secondary">Waiting for source data: usable files have not arrived. Awaiting scan setup: files are downloaded but source registration has not finished. Queued for scanning: inputs are registered and the scan is waiting for a worker.</Typography.Paragraph>
            <div>{progress.acquisition.unavailable} without provider coverage · {progress.acquisition.retrying} retry scheduled · {progress.acquisition.needsAttention} need attention</div>
            <Typography.Text type="secondary">Inputs arrive in stages. Registered scan totals grow as more areas are acquired.</Typography.Text></div>
          {canAdmin?<Space wrap>
            {progress.plans.filter(p=>p.failed>0).map(p=><Button key={p.id} disabled={!online||busy} onClick={()=>void action('/v5/rockdev/detector/acquisition/retry',{planId:p.id})}>Retry {p.failed} failed areas</Button>)}</Space>:null}
          {progress.problems.length?<div><Typography.Title level={5}>Waiting to retry / needs attention</Typography.Title>{progress.problems.map(p=><div className="discovery-work-row" key={p.id}>
            <div>{location(p.center)} · attempt {p.attempts}</div><div>{scanFailure(p.failureCode)}</div>
            <Typography.Text type="secondary">{p.retryAt?`Retry after ${date(p.retryAt)}`:'An acquisition retry is needed.'}</Typography.Text>
            {p.center?<Button size="small" onClick={()=>onLocate(p.center!)}>Locate</Button>:null}</div>)}</div>:null}
          <div><Typography.Title level={5}>Recent scan outcomes</Typography.Title>{progress.recent.length===0?<Typography.Text>No scan outcomes yet.</Typography.Text>:progress.recent.map(p=><div className="discovery-work-row" key={p.id}>
            <div>{p.modality==='LIDAR'?'LiDAR':'Imagery'} · {location(p.center)} · {scanStages[p.stage].label}</div>{p.failureCode?<div>{scanFailure(p.failureCode)}</div>:null}<Typography.Text type="secondary">{date(p.completedAt)}</Typography.Text>
            {p.center?<Button size="small" onClick={()=>onLocate(p.center!)}>Locate</Button>:null}</div>)}</div>
        </>:null}
      </Space>
    </WorkspacePanel>
  </section>;
}
