import type {DiscoveryScanCoverageProperties as DiscoveryCoverageProperties,DiscoveryProgress} from '@topomare/rockdev-contracts';

export const scanStages={AWAITING_DATA:{label:'Awaiting data',color:'#64748b',symbol:'○'},DOWNLOADING:{label:'Downloading data',color:'#c66a0a',symbol:'↓'},
  PREPARING:{label:'Preparing scans',color:'#c66a0a',symbol:'◇'},QUEUED:{label:'Queued',color:'#1266d3',symbol:'◷'},
  SCANNING:{label:'Scanning now',color:'#9333ea',symbol:'▶'},PARTIAL:{label:'Partly scanned',color:'#0e8a68',symbol:'◐'},
  SKIPPED:{label:'Skipped before scanning',color:'#855b3a',symbol:'×'},SCANNED:{label:'Scanned',color:'#0e8a68',symbol:'✓'},NO_COVERAGE:{label:'No usable data',color:'#475569',symbol:'×'}} as const;
export function scanAreaMessage(area:DiscoveryCoverageProperties|null|undefined,visibleCandidates?:number,filtered=false):string {
  if(!area)return 'No discovery survey is registered in this view.';
  if(area.scans.total===0)return area.stage==='NO_COVERAGE'?'No usable discovery inputs are available here.':'Not scanned yet. Source data is being acquired across the mainland.';
  if(filtered&&visibleCandidates===0&&(area.candidateCount??0)>0)return 'No candidates match your current filters. Scans have produced candidates in this view.';
  if(area.stage==='SKIPPED')return 'These cells were excluded before prediction scanning. Select an area to see why.';
  if(area.stage==='NO_COVERAGE')return 'The source has no usable pixels here. These cells are not retrying.';
  if(area.scans.completed===0&&!area.updating)return 'Not scanned yet. Registered scans are waiting or running.';
  if(area.candidateCount===0)return 'Completed scans have no current candidates in this view. This does not establish that no boulders are present.';
  return 'Coverage describes processed source areas. Candidate review and field confirmation are separate.';
}
export function discoveryHeadline(progress:DiscoveryProgress):string {
  if(progress.paused)return 'Mainland survey paused';
  const active=progress.active[0];
  if(active)return active.kind==='TRAIN'?'Training discovery model':active.kind==='EVALUATE'?'Evaluating discovery model':scanStages[active.stage].label;
  if(!progress.automaticScanning&&!progress.manualCells.some(c=>['WAITING_DATA','QUEUED','RUNNING'].includes(c.state)))return 'Automatic scanning off';
  if(progress.acquisition.needsAttention)return 'Some areas need attention';
  if(progress.scans.retrying||progress.acquisition.retrying)return 'Retry scheduled';
  if(progress.scans.queued||progress.acquisition.awaiting||progress.acquisition.preparing||progress.acquisition.downloading)return 'Waiting for a worker';
  return progress.scans.completed?'Available scans completed':'Survey not configured';
}
export function scanFailure(code:string|null):string {
  if(!code)return '';
  if(code==='OUTSIDE_MAINLAND')return 'Skipped: the cell lies outside mainland land coverage.';
  if(code==='GEOLOGY_UNSUITABLE_CELL')return 'Skipped before prediction: the entire cell has unsuitable mapped geological context.';
  if(code==='NO_VALID_SOURCE_PIXELS')return 'No usable source pixels in this cell. This is a final outcome; no retry is scheduled.';
  if(/lease|PAUSED/u.test(code))return 'Work was interrupted and will resume automatically.';
  if(/provider|download|dgt_|range/u.test(code))return 'Source data could not be retrieved or verified.';
  return 'The scan could not finish. Completed results are retained.';
}
