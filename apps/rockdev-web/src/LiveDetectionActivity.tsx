import {useLanguage} from './language.js';
import {Button,Progress,Typography} from 'antd';
import type {DiscoveryProgress,DiscoveryWorkerProgress} from '@topomare/rockdev-contracts';

export const workerStageLabels:Record<DiscoveryWorkerProgress['stage'],string>={
  STARTING:'Starting worker',PRIORITY_GRID:'Preparing survey grid',PRIORITY_RULES:'Evaluating priority rules',READING_INPUTS:'Checking retained source verification',PREPARING_LIDAR:'Preparing LiDAR points',
  DECODING_POINTS:'Decoding source points',CHECKPOINTING:'Saving a resumable checkpoint',RESOURCE_WAIT:'Waiting for server I/O capacity',
  PREPARING_IMAGERY:'Preparing imagery raster',GEOMETRY:'Detecting terrain geometry',LIDAR_MODEL:'Running LiDAR model',
  VISUAL_MODEL:'Running imagery model',REVIEW_SCENES:'Building candidate review images',REGISTERING:'Registering downloaded sources',
  MAP_LAYERS:'Building map rasters',TRAINING:'Training detection model',EVALUATING:'Evaluating detection model',SAVING_RESULTS:'Saving results',
};
const jobLabels={REFRESH_PRIORITIES:'Evaluating priority rules',SCAN:'Scanning cell',REGISTER_SOURCE:'Registering sources',PUBLISH_MAP_LAYERS:'Publishing map layers',PUBLISH_IMAGERY_OVERVIEW:'Preparing imagery overviews',TRAIN:'Training model',EVALUATE:'Evaluating model',DOWNLOAD:'Downloading data'};
export function LiveDetectionActivity({progress,online,stale,onLocate}:{progress:DiscoveryProgress|undefined;online:boolean;stale:boolean;onLocate:(center:[number,number])=>void}) {
  const {t,dateLocale}=useLanguage();
  const active=progress?.active.filter(w=>w.kind!=='DOWNLOAD')??[];
  const scans=progress?.scans,finished=scans?scans.completed+scans.skipped+scans.unavailable:0;
  return <section className="live-detection-activity" aria-label={t("Live detection activity")}>
    <Typography.Text strong>{t("Detection activity")}</Typography.Text>
    <Typography.Text type="secondary">{!online ? t("Offline · last received activity") : stale ? t("Last received activity · awaiting an update") : t("Live · refreshes every 5 seconds")}</Typography.Text>
    {progress?.schemaVersion===7?<Typography.Text type="secondary">{t(progress.scannerRevision?'Current scanner revision':'Scanner revision unavailable')}</Typography.Text>:null}
    {active.length===0?<div>{progress?.paused ? t("Detection is paused.") : progress?.automaticProgressionPaused ? t("Automatic scanning is paused after completing a selection.") : scans?.queued ? t("No detection worker is running. Scans are queued.") : t("No detection worker is running now.")}</div>:active.map(work=>{
      const details=work.activity,reported=details?.reportedAt,steps=details?.progress;
      const fresh=online&&!stale&&Boolean(reported)&&Date.now()-Date.parse(reported!)<90000;
      return <article className="discovery-work-row" key={work.id}>
        <Typography.Text strong>{t(jobLabels[work.kind])}{work.modality?` · ${work.modality==='LIDAR'?'LiDAR':t('Imagery')}`:''}</Typography.Text>
        {progress?.schemaVersion===7&&work.kind==='SCAN'&&'scannerRevision' in work&&work.scannerRevision!==progress.scannerRevision?<Typography.Text type="warning">{t('Earlier scanner revision · excluded from current progress')}</Typography.Text>:null}
        {work.center?<div>{work.center[1].toFixed(4)}, {work.center[0].toFixed(4)}{work.kind==='SCAN' ? t(" · 512 × 512 m") : ''}</div>:null}
        <div>{work.priority?.reasons.join(' · ')}</div>
        <div role="status">{steps ? t(workerStageLabels[steps.stage]) : t("Waiting for the worker to report its stage")}</div>
        {fresh?<progress className="discovery-stage-progress" aria-label={t("Current worker stage in progress")}/>:null}
        {steps?<><Progress percent={Math.round(steps.completedSteps/steps.totalSteps*100)} showInfo={false} size="small" aria-label={t("Completed processing stages")}/>
          <div>{steps.completedSteps.toLocaleString()} / {steps.totalSteps.toLocaleString()} {steps.stage==='PRIORITY_GRID' ? t("survey areas prepared") : work.kind==='REFRESH_PRIORITIES' ? t("cells evaluated") : t("stages complete")}</div>
          <small>{work.kind==='REFRESH_PRIORITIES' ? t("Rules are evaluated in resumable batches.") : t("Stages take different amounts of time.")}</small></>:null}
        {details?.sourceId?<div className="discovery-source-name">{t("Source: {value1}", {value1: details.sourceId})}</div>:null}
        {details?.files[0]?<div className="discovery-source-name">{t("Input: {value1}", {value1: details.files[0]})}</div>:null}
        {details?.files.length?<details><summary>{t("Source files ({value1}{value2})", {value1: details.files.length, value2: details.filesTruncated?'+':''})}</summary>
          <ul className="discovery-source-files">{details.files.map((file,i)=><li key={`${i}:${file}`}>{file}</li>)}</ul>
        </details>:null}
        {reported?<Typography.Text type="secondary">{t("Worker updated {value1}", {value1: new Date(reported).toLocaleTimeString(dateLocale)})}</Typography.Text>:null}
        {work.center?<Button size="small" onClick={()=>onLocate(work.center!)}>{t("Show active area")}</Button>:null}
      </article>;
    })}
    {scans&&scans.total>0?<><Progress percent={Math.round(finished/scans.total*100)} showInfo={false} size="small" aria-label={t("Finished scan jobs")}/>
      <div>{t("{value1} / {value2} admitted scan jobs finished", {value1: finished.toLocaleString(), value2: scans.total.toLocaleString()})}</div>
      <Typography.Text type="secondary">{t("Includes skipped and unusable cells. More jobs are added as data arrives.")}</Typography.Text>
      <Typography.Text type="secondary">{t("Counts are scan jobs. Repeated scans of the same cell count separately.")}</Typography.Text></>:scans&&progress?.schemaVersion===7&&progress.scannerRevision?<div role="status">{t("No scan jobs admitted for this revision yet.")}</div>:null}
  </section>;
}
