import {Button,Progress,Typography} from 'antd';
import type {DiscoveryProgress,DiscoveryWorkerProgress} from '@topomare/rockdev-contracts';

export const workerStageLabels:Record<DiscoveryWorkerProgress['stage'],string>={
  STARTING:'Starting worker',PRIORITY_GRID:'Preparing survey grid',PRIORITY_RULES:'Evaluating priority rules',READING_INPUTS:'Checking source files',PREPARING_LIDAR:'Preparing LiDAR raster',
  PREPARING_IMAGERY:'Preparing imagery raster',GEOMETRY:'Detecting terrain geometry',LIDAR_MODEL:'Running LiDAR model',
  VISUAL_MODEL:'Running imagery model',REVIEW_SCENES:'Building candidate review images',REGISTERING:'Registering downloaded sources',
  MAP_LAYERS:'Building map rasters',TRAINING:'Training detection model',EVALUATING:'Evaluating detection model',SAVING_RESULTS:'Saving results',
};
const jobLabels={REFRESH_PRIORITIES:'Evaluating priority rules',SCAN:'Scanning cell',REGISTER_SOURCE:'Registering sources',PUBLISH_MAP_LAYERS:'Publishing map layers',TRAIN:'Training model',EVALUATE:'Evaluating model',DOWNLOAD:'Downloading data'};
export function LiveDetectionActivity({progress,online,stale,onLocate}:{progress:DiscoveryProgress|undefined;online:boolean;stale:boolean;onLocate:(center:[number,number])=>void}) {
  const active=progress?.active.filter(w=>w.kind!=='DOWNLOAD')??[];
  const scans=progress?.scans,finished=scans?scans.completed+scans.skipped+scans.unavailable:0;
  return <section className="live-detection-activity" aria-label="Live detection activity">
    <Typography.Text strong>Detection activity</Typography.Text>
    <Typography.Text type="secondary">{!online?'Offline · last received activity':stale?'Last received activity · awaiting an update':'Live · refreshes every 5 seconds'}</Typography.Text>
    {active.length===0?<div>{progress?.paused?'Detection is paused.':scans?.queued?'No detection worker is running. Scans are queued.':'No detection worker is running now.'}</div>:active.map(work=>{
      const details=work.activity,reported=details?.reportedAt,steps=details?.progress;
      const fresh=online&&!stale&&Boolean(reported)&&Date.now()-Date.parse(reported!)<90000;
      return <article className="discovery-work-row" key={work.id}>
        <Typography.Text strong>{jobLabels[work.kind]}{work.modality?` · ${work.modality==='LIDAR'?'LiDAR':'Imagery'}`:''}</Typography.Text>
        {work.center?<div>{work.center[1].toFixed(4)}, {work.center[0].toFixed(4)}{work.kind==='SCAN'?' · 512 × 512 m':''}</div>:null}
        <div>{work.priority?.reasons.join(' · ')}</div>
        <div role="status">{steps?workerStageLabels[steps.stage]:'Waiting for the worker to report its stage'}</div>
        {fresh?<progress className="discovery-stage-progress" aria-label="Current worker stage in progress"/>:null}
        {steps?<><Progress percent={Math.round(steps.completedSteps/steps.totalSteps*100)} showInfo={false} size="small" aria-label="Completed processing stages"/>
          <div>{steps.completedSteps.toLocaleString()} / {steps.totalSteps.toLocaleString()} {steps.stage==='PRIORITY_GRID'?'survey areas prepared':work.kind==='REFRESH_PRIORITIES'?'cells evaluated':'stages complete'}</div>
          <small>{work.kind==='REFRESH_PRIORITIES'?'Rules are evaluated in resumable batches.':'Stages take different amounts of time.'}</small></>:null}
        {details?.sourceId?<div className="discovery-source-name">Source: {details.sourceId}</div>:null}
        {details?.files[0]?<div className="discovery-source-name">Input: {details.files[0]}</div>:null}
        {details?.files.length?<details><summary>Source files ({details.files.length}{details.filesTruncated?'+':''})</summary>
          <ul className="discovery-source-files">{details.files.map((file,i)=><li key={`${i}:${file}`}>{file}</li>)}</ul>
        </details>:null}
        {reported?<Typography.Text type="secondary">Worker updated {new Date(reported).toLocaleTimeString()}</Typography.Text>:null}
        {work.center?<Button size="small" onClick={()=>onLocate(work.center!)}>Show active area</Button>:null}
      </article>;
    })}
    {scans&&scans.total>0?<><Progress percent={Math.round(finished/scans.total*100)} showInfo={false} size="small" aria-label="Finished scan jobs"/>
      <div>{finished.toLocaleString()} / {scans.total.toLocaleString()} admitted scan jobs finished</div>
      <Typography.Text type="secondary">Includes skipped and unusable cells. More jobs are added as data arrives.</Typography.Text></>:null}
  </section>;
}
