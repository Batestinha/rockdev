import {useLanguage} from './language.js';
import {Button,Progress,Typography} from 'antd';
import type {DiscoveryProgress} from '@topomare/rockdev-contracts';

export const downloadPhaseLabels={QUEUED:'Queued for download',DISCOVERING:'Checking available source files',WAITING_FOR_WORKER:'Waiting for a download worker',
  DOWNLOADING:'Last reported: downloading data',VALIDATING:'Last reported: verifying / storing files',REGISTERING:'Registering sources for scanning',
  READY:'Ready for scanning',NO_DATA:'No provider data',RETRYING:'Waiting to retry',NEEDS_ATTENTION:'Needs attention',PAUSED:'Paused',
  WAITING_FOR_REGISTRATION:'Waiting for source registration',WAITING_FOR_PROCESSING:'Waiting for processing capacity',DISABLED:'Automatic acquisition off',IDLE:'No downloads pending'} as const;
const bytes=(n:number,locale:string)=>n>=1e9?`${(n/1e9).toLocaleString(locale,{maximumFractionDigits:2})} GB`:n>=1e6?`${(n/1e6).toLocaleString(locale,{maximumFractionDigits:1})} MB`:`${n.toLocaleString(locale)} bytes`;
const date=(s:string|null,locale:string,empty:string)=>s?new Date(s).toLocaleString(locale):empty;

export function DownloadLifecycle({downloads,online,stale,onLocate}:{downloads:DiscoveryProgress['downloads'];online:boolean;stale:boolean;onLocate:(center:[number,number])=>void}) {
  const {t,dateLocale}=useLanguage();
  // The legacy workerAlive field is a claim-lease projection, not a live
  // process check. A stopped worker can retain its lease until recovery.
  const current=downloads?.recent.find(a=>a.workerAlive);
  return <section className="download-lifecycle" aria-label={t("Download lifecycle")}>
    <Typography.Text strong>{t("Data downloads")}</Typography.Text>
    <div role="status">{!online ? t("Offline · last received download status") : stale ? t("Download status is out of date") : downloads ? t(downloadPhaseLabels[downloads.status]) : t("Checking downloads…")}</div>
    {downloads?<>
      <Typography.Text type="secondary">{t("{value1} survey areas queued for data", {value1: downloads.queuedAreas.toLocaleString()})}</Typography.Text>
      {downloads.status==='WAITING_FOR_PROCESSING'?<div>{t("Background downloads wait for fewer than {value1} pending processing jobs. Currently {value2} pending. Manual selections and earlier geographic priorities can advance sooner.", {value1: downloads.backlogLimit??t("Unknown"), value2: downloads.processingBacklog.toLocaleString(dateLocale)})}</div>:null}
      {downloads.status==='WAITING_FOR_REGISTRATION'?<div>{t("Downloaded files are verified. Source registration must finish before the next area can download.")}</div>:null}
      {current?<><Typography.Text type="secondary">{t("Last worker report: {value1}", {value1: date(current.heartbeatAt,dateLocale,t("No activity recorded"))})}</Typography.Text>
        <div>{t("A report can remain after a worker stops. It does not confirm a worker is running now.")}</div>
        <div>{current.currentFile?<><strong>{t("Last reported file: {value1} / {value2}", {value1: current.currentFile.ordinal+1, value2: current.totalFiles})}</strong>
          <div className="discovery-source-name">{current.currentFile.name}</div>
          <div>{current.currentFile.collection} · {bytes(current.currentFile.expectedBytes,dateLocale)}</div></>:null}</div>
        <Progress percent={current.totalFiles?Math.min(100,Math.round(current.validatedFiles/current.totalFiles*100)):0} showInfo={false} size="small" aria-label={t("Download verified file progress")}/>
        <div>{t("{value1} / {value2} files verified · {value3} verified", {value1: current.validatedFiles, value2: current.totalFiles, value3: bytes(current.validatedBytes,dateLocale)})}</div>
        <Typography.Text type="secondary">{t("The current file is counted after verification.")}</Typography.Text>
        <Button size="small" onClick={()=>onLocate(current.center)}>{t("Show download area")}</Button></>:null}
      <details><summary>{t("Download lifecycle & recent areas")}</summary>
        <ol className="download-lifecycle-steps"><li>{t("Queue area")}</li><li>{t("Check source inventory")}</li><li>{t("Download files")}</li><li>{t("Verify and store each file")}</li><li>{t("Register sources")}</li><li>{t("Ready for scanning")}</li></ol>
        <Typography.Paragraph type="secondary">{t("Each file is checked before it is stored. Progress counts verified files and bytes; a partly transferred file is not included.")}</Typography.Paragraph>
        {downloads.recent.length===0?<div>{t("No acquisition activity yet.")}</div>:downloads.recent.map(a=><article className="discovery-work-row" key={a.cellId} aria-label={t("Download area {value1}, {value2}", {value1: a.center[1].toFixed(3), value2: a.center[0].toFixed(3)})}>
          <Typography.Text strong>{t(downloadPhaseLabels[a.phase])} · {a.center[1].toFixed(3)}, {a.center[0].toFixed(3)}</Typography.Text>
          {a.totalFiles>0?<><Progress percent={Math.min(100,Math.round(a.validatedFiles/a.totalFiles*100))} size="small" status={a.phase==='NEEDS_ATTENTION'?'exception':'normal'} aria-label={t("Verified files")}/>
            <div>{t("{value1} / {value2} files verified · {value3} stored", {value1: a.validatedFiles, value2: a.totalFiles, value3: a.publishedFiles})}</div>
            <div>{t("{value1} / {value2} verified", {value1: bytes(a.validatedBytes,dateLocale), value2: bytes(a.totalBytes,dateLocale)})}</div></>:null}
          <Typography.Text type="secondary">{t("Last activity: {value1}", {value1: date(a.lastActivityAt,dateLocale,t("No activity recorded"))})}</Typography.Text>
          {a.heartbeatAt?<Typography.Text type="secondary">{t("Last worker report: {value1}", {value1: date(a.heartbeatAt,dateLocale,t("No activity recorded"))})}</Typography.Text>:null}
          {a.completedAt?<div>{t("Download completed: {value1}", {value1: date(a.completedAt,dateLocale,t("No activity recorded"))})}</div>:null}
          {a.retryAt?<div>{t("Retry after {value1}", {value1: date(a.retryAt,dateLocale,t("No activity recorded"))})}</div>:null}
          {a.failureCode?<Typography.Text type="warning">{a.failureCode.startsWith('discovery_') ? t("Source processing needs a retry.") : t("Acquisition needs a retry.")}</Typography.Text>:null}
          <Button size="small" onClick={()=>onLocate(a.center)}>{t("Show area")}</Button>
        </article>)}
      </details>
    </>:null}
  </section>;
}
