import {useLanguage} from './language.js';
import {WorkspacePanel} from './WorkspacePanel.js';
import {discoveryCoverageStage,type DiscoveryCoverageMode} from '@topomare/rockdev-contracts';
import {useState} from 'react';
import {Alert,Button,Space,Tag,Typography} from 'antd';
import type {DiscoveryScanCoverage as DiscoveryCoverage,DiscoveryScanCoverageProperties as DiscoveryCoverageProperties,DiscoveryProgress} from '@topomare/rockdev-contracts';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {discoveryHeadline,scanAreaMessage,scanFailure,scanStages} from './discovery-progress.js';
import {ScanStatusSwatch} from './ScanStatusSwatch.js';
import {DownloadLifecycle} from './DownloadLifecycle.js';
import {LiveDetectionActivity} from './LiveDetectionActivity.js';

const date=(s:string|null,locale:string,empty:string)=>s?new Date(s).toLocaleString(locale):empty;
function Counts({title,value}:{title:string;value:DiscoveryProgress['scans']}) {
  const {t,tm}=useLanguage();
  return <div><Typography.Text strong>{title}</Typography.Text><div>{t("{value1} running · {value2} queued · {value3} completed{value4}{value5}{value6}", {value1: value.running, value2: value.queued, value3: value.completed, value4: value.retrying ? t(" · {value1} waiting to retry", {value1: value.retrying}) : '', value5: value.skipped ? t(" · {value1} skipped", {value1: value.skipped}) : '', value6: value.unavailable ? t(" · {value1} without usable data", {value1: value.unavailable}) : ''})}</div></div>;
}
function ScanOverview({value}:{value:DiscoveryProgress['scans']}) {
  const {t,tm}=useLanguage();
  return <div className="discovery-scan-overview" aria-label={t("Scan jobs by status")}>
    {(['SCANNED','SCANNING','QUEUED'] as const).map(stage=><div key={stage} className="discovery-scan-stat">
      <span><ScanStatusSwatch stage={stage}/>{t(scanStages[stage].label)}</span>
      <strong>{value[stage==='SCANNED'?'completed':stage==='SCANNING'?'running':'queued'].toLocaleString()}</strong>
    </div>)}
  </div>;
}
function ScanOutcomes({items,onLocate,showRevision=false}:{items:DiscoveryProgress['recent'];onLocate:(center:[number,number])=>void;showRevision?:boolean}) {
  const {t,dateLocale}=useLanguage();
  return <>{items.length===0?<Typography.Text>{t("No scan outcomes yet.")}</Typography.Text>:items.filter(p=>p.modality!=='VISUAL').map(p=><div className="discovery-work-row" key={p.id}>
    <div>{t("LiDAR")} · {p.center?`${p.center[1].toFixed(3)}, ${p.center[0].toFixed(3)}`:t('Mainland')} · {t(scanStages[p.stage].label)}</div>
    {showRevision&&'scannerRevision' in p?<div>{t('Scanner revision')}: {typeof p.scannerRevision==='string'?<span title={p.scannerRevision}>{p.scannerRevision.replace(/^historical-/u,'').slice(0,12)}</span>:t('Unknown')}</div>:null}
    {p.failureCode?<div>{t(scanFailure(p.failureCode))}</div>:null}
    <Typography.Text type="secondary">{date(p.completedAt,dateLocale,t('No completed progress yet'))}</Typography.Text>
    {p.center?<Button size="small" onClick={()=>onLocate(p.center!)}>{t("Locate")}</Button>:null}
  </div>)}</>;
}
function AreaCoverage({area}:{area:DiscoveryCoverageProperties}) {
  const {t,tm}=useLanguage();
  return <div className="scan-area-facts">{(['lidar'] as const).map(key=>{
    const facts=area.sourceCoverage[key],km=(value:number)=>`${(value/1e6).toFixed(3)} km²`;
    return <div key={key}><strong>{t("LiDAR")}</strong>
      <div>{t("Source checked: {value1} of {value2}", {value1: km(facts.measuredAreaSquareMetres), value2: km(area.cellAreaSquareMetres)})}</div>
      <div>{t("Usable pixels: {value1}", {value1: facts.validAreaSquareMetres===null ? t("Unknown") : km(facts.validAreaSquareMetres)})}</div>
      <div>{t("Processed: {value1}", {value1: facts.processedAreaSquareMetres===null ? t("Unknown") : km(facts.processedAreaSquareMetres)})}</div>
      {facts.measuredAreaSquareMetres<area.cellAreaSquareMetres?<small>{t("Unmeasured area remains unknown.")}</small>:null}
    </div>;
  })}</div>;
}
export function DiscoveryProgressPanel({online,canAdmin,progress,coverage,error,stale,coverageUpdating,coverageVisible,coverageStale,coverageMode,selected,onSelect,
  detailsOpen,onDetailsOpen,onBack,onLocate,onRefresh,visibleCandidates,filtered}:{online:boolean;canAdmin:boolean;progress:DiscoveryProgress|undefined;
  coverage:DiscoveryCoverage|undefined;error:string|undefined;stale:boolean;coverageUpdating?:boolean;coverageVisible:boolean;
  coverageStale:boolean;coverageMode:DiscoveryCoverageMode;
  selected:DiscoveryCoverageProperties|undefined;onSelect:(v:DiscoveryCoverageProperties|undefined)=>void;detailsOpen:boolean;onDetailsOpen:(v:boolean)=>void;
  onBack?:()=>void;
  onLocate:(v:[number,number])=>void;onRefresh:()=>void;visibleCandidates:number;filtered:boolean}) {
  const {t,dateLocale,tm}=useLanguage();
  const [busy,setBusy]=useState(false),[actionError,setActionError]=useState<string>();
  const action=async(path:string,body:unknown,method='POST')=>{setBusy(true);try{
    const r=await apiRequest(path,{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    if(!r.ok)throw Error(`Could not update processing (${r.status})`);setActionError(undefined);onRefresh();
  }catch(e){setActionError(e instanceof Error?e.message:'Could not update processing');}finally{setBusy(false);}};
  const area=selected?(coverage?.features.find(f=>f.id===selected.id)?.properties??selected):coverage?.summary,active=progress?.active[0];
  const title=t(!progress?(online?'Checking discovery progress…':'Connect to load discovery progress'):stale?(online?'Discovery status is out of date':'Offline · last received status'):discoveryHeadline(progress));
  const formatDate=(value:string|null)=>date(value,dateLocale,t('No completed progress yet'));
  const formatLocation=(center:[number,number]|null)=>center?`${center[1].toFixed(3)}, ${center[0].toFixed(3)}`:t('Mainland');
  const open=()=>{onSelect(undefined);onDetailsOpen(true);};
  return <section className="discovery-progress-card" aria-label={t("Discovery progress")}>
    <Typography.Text strong>{t("Discovery processing")}</Typography.Text>
    <div role="status" className="discovery-live-status"><span aria-hidden="true">{stale?'◷':active?'▶':progress?.paused||progress?.automaticProgressionPaused?'Ⅱ':'○'}</span> {title}</div>
    <LiveDetectionActivity progress={progress} online={online} stale={stale} onLocate={onLocate}/>
    <DownloadLifecycle downloads={progress?.downloads} online={online} stale={stale} onLocate={onLocate}/>
    {progress?<><Typography.Text strong>{t(progress.schemaVersion===7?'Mainland · current scanner revision':"Mainland · scan jobs")}</Typography.Text><ScanOverview value={progress.scans}/>
      {progress.scans.running===0?<Typography.Text>{t("No prediction scan is running now.")}</Typography.Text>:null}
      <Typography.Text type="secondary">{t("{value1} downloading · {value2} verifying · {value3} downloaded, awaiting scan setup", {value1: progress.acquisition.downloading, value2: progress.acquisition.validating, value3: progress.acquisition.preparing})}</Typography.Text>
      {progress.scans.skipped||progress.scans.unavailable||progress.scans.retrying?<Typography.Text type="secondary">{t("{value1} skipped · {value2} without usable data · {value3} waiting to retry", {value1: progress.scans.skipped, value2: progress.scans.unavailable, value3: progress.scans.retrying})}</Typography.Text>:null}
      <Typography.Text type="secondary">{t("Last progress: {value1}", {value1: formatDate(progress.lastProgressAt)})}</Typography.Text></>:null}
    {progress?.schemaVersion===7&&progress.history.scans.total>0?<details className="discovery-scan-history">
      <summary>{t('Earlier scanner revisions · {value1} completed', {value1:progress.history.scans.completed.toLocaleString(dateLocale)})}</summary>
      <Typography.Paragraph type="secondary">{t('Historical jobs do not count toward current scan progress or coverage. Their results remain available in Candidates → Scanner history.')}</Typography.Paragraph>
      <Counts title={t('Historical scan jobs')} value={progress.history.scans}/>
      <Typography.Paragraph type="secondary">{t('Counts are scan jobs. Repeated scans of the same cell count separately.')}</Typography.Paragraph>
      <Typography.Text strong>{t('Recent historical scan outcomes')}</Typography.Text>
      <ScanOutcomes items={progress.history.recent} onLocate={onLocate} showRevision/>
    </details>:null}
    {error?<Typography.Text type="warning">{tm(error)}</Typography.Text>:null}
    <Space wrap><Button size="small" onClick={open}>{t("Details")}</Button>
      <Button size="small" disabled={!online} onClick={onRefresh}>{t("Refresh")}</Button></Space>
    <div className="discovery-view-status"><Typography.Text strong>{online ? t("This map view") : t("Downloaded coverage snapshot")}</Typography.Text>
      {online&&coverage?.schemaVersion===8&&coverage.scannerRevision?<Typography.Text type="secondary">{t("Coverage uses the current scanner revision.")}</Typography.Text>:null}
      {!online&&coverage?<Typography.Paragraph type="secondary">{t("Saved {value1} · covers the downloaded region. Live job status is unavailable.", {value1: formatDate(coverage.generatedAt)})}</Typography.Paragraph>:null}
      {coverageUpdating?<div role="status">{t("Updating this view…")}</div>:coverage?.summary?<AreaCoverage area={coverage.summary}/>:<div>{!coverage ? t(coverageVisible?'Checking coverage…':'Coverage layer is off') : t("No survey coverage here")}</div>}
      {coverage&&!coverageUpdating?<Typography.Text type="secondary">{t(scanAreaMessage(coverage.summary,visibleCandidates,filtered))}</Typography.Text>:null}
    </div>
    <WorkspacePanel historyKey="discovery-progress" title={selected ? t("Discovery in selected area") : t("Mainland discovery progress")} open={detailsOpen} onClose={()=>onDetailsOpen(false)} {...(onBack?{onBack}:{})}>
      <Space direction="vertical" size="middle" style={{width:'100%'}}>
        {stale?<Alert type="warning" message={title} description={t("Last refreshed: {value1}", {value1: formatDate(progress?.generatedAt??null)})}/>:null}
        {actionError?<Alert type="error" message={tm(actionError)}/>:null}
        {area?<><Typography.Title level={5}>{scanStages[discoveryCoverageStage(area,coverageMode)].symbol} {t(scanStages[discoveryCoverageStage(area,coverageMode)].label)}</Typography.Title>
          <Space wrap>{area.paused?<Tag>{t("Paused")}</Tag>:null}{area.updating?<Tag color="blue">{t("Update queued or running")}</Tag>:null}
            {area.retrying?<Tag color="orange">{t("{value1} retry scheduled", {value1: area.retrying})}</Tag>:null}{area.needsAttention?<Tag color="red">{t("Needs attention")}</Tag>:null}</Space>
          {coverageStale?<Alert type="warning" message={t("Coverage could not be refreshed. These are the last received cells.")}/>:null}
          <AreaCoverage area={area}/>
          <Typography.Paragraph>{t(scanAreaMessage(area))}</Typography.Paragraph>
          <Counts title={t("LiDAR jobs in this area")} value={area.lidar}/>
          <Typography.Text type="secondary">{t("Processed source areas may contain gaps. Scan completion does not establish boulder presence or climbing suitability.")}</Typography.Text>
          <Typography.Text>{t("Latest completed scan: {value1}", {value1: formatDate(area.lastCompletedAt)})}</Typography.Text>
          {area.retryAt?<Typography.Text>{t("Retry after {value1}", {value1: formatDate(area.retryAt)})}</Typography.Text>:null}
          {area.failureCode?<Alert type="warning" message={t(scanFailure(area.failureCode))} description={area.failureCode}/>:null}
          {selected?<Button onClick={()=>onLocate(area.center)}>{t("Show area on map")}</Button>:null}</>:null}
        {progress?<><Counts title={t(progress.schemaVersion===7?'Mainland · LiDAR · current revision':"Mainland · LiDAR")} value={progress.lidar}/>
          <div><Typography.Text strong>{t("Source acquisition")}</Typography.Text>
            <div>{t("{value1} / {value2} areas registered for discovery", {value1: progress.acquisition.registered, value2: progress.acquisition.total})}</div>
            <div>{t("{value1} waiting for source data · {value2} downloading · {value3} verifying · {value4} downloaded, awaiting scan setup", {value1: progress.acquisition.awaiting, value2: progress.acquisition.downloading, value3: progress.acquisition.validating, value4: progress.acquisition.preparing})}</div>
            <Typography.Paragraph type="secondary">{t("Waiting for source data: usable files have not arrived. Awaiting scan setup: files are downloaded but source registration has not finished. Queued for scanning: inputs are registered and the scan is waiting for a worker.")}</Typography.Paragraph>
            <div>{t("{value1} without provider coverage · {value2} retry scheduled · {value3} need attention", {value1: progress.acquisition.unavailable, value2: progress.acquisition.retrying, value3: progress.acquisition.needsAttention})}</div>
            <Typography.Text type="secondary">{t("Inputs arrive in stages. Registered scan totals grow as more areas are acquired.")}</Typography.Text></div>
          {canAdmin?<Space wrap>
            {progress.plans.filter(p=>p.failed>0).map(p=><Button key={p.id} disabled={!online||busy} onClick={()=>void action('/v5/rockdev/detector/acquisition/retry',{planId:p.id})}>{t("Retry {value1} failed areas", {value1: p.failed})}</Button>)}</Space>:null}
          {progress.problems.length?<div><Typography.Title level={5}>{t("Waiting to retry / needs attention")}</Typography.Title>{progress.problems.map(p=><div className="discovery-work-row" key={p.id}>
            <div>{t("{value1} · attempt {value2}", {value1: formatLocation(p.center), value2: p.attempts})}</div><div>{t(scanFailure(p.failureCode))}</div>
            <Typography.Text type="secondary">{p.retryAt ? t("Retry after {value1}", {value1: formatDate(p.retryAt)}) : t("An acquisition retry is needed.")}</Typography.Text>
            {p.center?<Button size="small" onClick={()=>onLocate(p.center!)}>{t("Locate")}</Button>:null}</div>)}</div>:null}
          <div><Typography.Title level={5}>{t(progress.schemaVersion===7?'Recent scan outcomes · current revision':"Recent scan outcomes")}</Typography.Title><ScanOutcomes items={progress.recent} onLocate={onLocate}/></div>
        </>:null}
      </Space>
    </WorkspacePanel>
  </section>;
}
