import {Button,Progress,Typography} from 'antd';
import type {DiscoveryProgress} from '@topomare/rockdev-contracts';

export const downloadPhaseLabels={QUEUED:'Queued for download',DISCOVERING:'Checking available source files',WAITING_FOR_WORKER:'Waiting for a download worker',
  DOWNLOADING:'Downloading data now',VALIDATING:'Verifying and storing downloaded files',REGISTERING:'Registering sources for scanning',
  READY:'Ready for scanning',NO_DATA:'No provider data',RETRYING:'Waiting to retry',NEEDS_ATTENTION:'Needs attention',PAUSED:'Paused',
  WAITING_FOR_REGISTRATION:'Waiting for source registration',WAITING_FOR_PROCESSING:'Waiting for processing capacity',DISABLED:'Automatic acquisition off',IDLE:'No downloads pending'} as const;
const bytes=(n:number)=>n>=1e9?`${(n/1e9).toFixed(2)} GB`:n>=1e6?`${(n/1e6).toFixed(1)} MB`:`${n.toLocaleString()} bytes`;
const date=(s:string|null)=>s?new Date(s).toLocaleString():'No activity recorded';

export function DownloadLifecycle({downloads,online,stale,onLocate}:{downloads:DiscoveryProgress['downloads'];online:boolean;stale:boolean;onLocate:(center:[number,number])=>void}) {
  const current=downloads?.recent.find(a=>a.workerAlive);
  return <section className="download-lifecycle" aria-label="Download lifecycle">
    <Typography.Text strong>Data downloads</Typography.Text>
    <div role="status">{!online?'Offline · last received download status':stale?'Download status is out of date':downloads?downloadPhaseLabels[downloads.status]:'Checking downloads…'}</div>
    {downloads?<>
      <Typography.Text type="secondary">{downloads.queuedAreas.toLocaleString()} survey areas queued for data</Typography.Text>
      {downloads.status==='WAITING_FOR_PROCESSING'?<div>Background downloads wait for fewer than {downloads.backlogLimit} pending processing jobs. Currently {downloads.processingBacklog.toLocaleString()} pending. Manual selections and earlier geographic priorities can advance sooner.</div>:null}
      {downloads.status==='WAITING_FOR_REGISTRATION'?<div>Downloaded files are verified. Source registration must finish before the next area can download.</div>:null}
      {current?<><div>{current.currentFile?<><strong>{current.currentFile.state==='DOWNLOADING'?'Downloading':'Verifying / storing'} file {current.currentFile.ordinal+1} / {current.totalFiles}</strong>
          <div className="discovery-source-name">{current.currentFile.name}</div>
          <div>{current.currentFile.collection} · {bytes(current.currentFile.expectedBytes)}</div>
          {online&&!stale?<progress className="discovery-stage-progress" aria-label="Current file transfer in progress"/>:null}</>:null}</div>
        <Progress percent={current.totalFiles?Math.min(100,Math.round(current.validatedFiles/current.totalFiles*100)):0} showInfo={false} size="small" aria-label="Download verified file progress"/>
        <div>{current.validatedFiles} / {current.totalFiles} files verified · {bytes(current.validatedBytes)} verified</div>
        <Typography.Text type="secondary">The current file is counted after verification.</Typography.Text>
        <Button size="small" onClick={()=>onLocate(current.center)}>Show download area</Button></>:null}
      <details><summary>Download lifecycle & recent areas</summary>
        <ol className="download-lifecycle-steps"><li>Queue area</li><li>Check source inventory</li><li>Download files</li><li>Verify and store each file</li><li>Register sources</li><li>Ready for scanning</li></ol>
        <Typography.Paragraph type="secondary">Each file is checked before it is stored. Progress counts verified files and bytes; a partly transferred file is not included.</Typography.Paragraph>
        {downloads.recent.length===0?<div>No acquisition activity yet.</div>:downloads.recent.map(a=><article className="discovery-work-row" key={a.cellId} aria-label={`Download area ${a.center[1].toFixed(3)}, ${a.center[0].toFixed(3)}`}>
          <Typography.Text strong>{downloadPhaseLabels[a.phase]} · {a.center[1].toFixed(3)}, {a.center[0].toFixed(3)}</Typography.Text>
          {a.totalFiles>0?<><Progress percent={Math.min(100,Math.round(a.validatedFiles/a.totalFiles*100))} size="small" status={a.phase==='NEEDS_ATTENTION'?'exception':'normal'} aria-label="Verified files"/>
            <div>{a.validatedFiles} / {a.totalFiles} files verified · {a.publishedFiles} stored</div>
            <div>{bytes(a.validatedBytes)} / {bytes(a.totalBytes)} verified</div></>:null}
          <Typography.Text type="secondary">Last activity: {date(a.lastActivityAt)}</Typography.Text>
          {a.workerAlive?<Typography.Text type="secondary">Worker heartbeat: {date(a.heartbeatAt)}</Typography.Text>:null}
          {a.completedAt?<div>Download completed: {date(a.completedAt)}</div>:null}
          {a.retryAt?<div>Retry after {date(a.retryAt)}</div>:null}
          {a.failureCode?<Typography.Text type="warning">{a.failureCode.startsWith('discovery_')?'Source processing needs a retry.':'Acquisition needs a retry.'}</Typography.Text>:null}
          <Button size="small" onClick={()=>onLocate(a.center)}>Show area</Button>
        </article>)}
      </details>
    </>:null}
  </section>;
}
