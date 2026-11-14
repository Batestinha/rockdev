import type {DiscoveryScanCoverageProperties as DiscoveryCoverageProperties,DiscoveryProgress} from '@topomare/rockdev-contracts';

// Scan coverage uses one solid-fill palette in both map engines. Each lifecycle
// has its own color because Google 3D does not support MapLibre fill patterns.
export const scanStages={NOT_SCANNED:{label:'Not scanned by the current scanner',color:'#94a3b8',symbol:'○'},AWAITING_DATA:{label:'Waiting for source data',color:'#64748b',symbol:'○'},DOWNLOADING:{label:'Last reported: downloading data',color:'#0284c7',symbol:'↓'},
  VALIDATING:{label:'Last reported: verifying / storing files',color:'#7c3aed',symbol:'◇'},
  PREPARING:{label:'Downloaded · awaiting scan setup',color:'#a16207',symbol:'◇'},QUEUED:{label:'Queued for scanning',color:'#2563eb',symbol:'◷'},
  SCANNING:{label:'Scanning now',color:'#c026d3',symbol:'▶'},
  WAITING_PUBLICATION:{label:'Scanned · awaiting publication',color:'#eab308',symbol:'◷'},PUBLISHING:{label:'Publishing layers',color:'#db2777',symbol:'↑'},PARTIAL:{label:'Partly processed',color:'#ea580c',symbol:'◐'},
  READY:{label:'Ready · layers available',color:'#15803d',symbol:'✓'},
  SKIPPED:{label:'Skipped before scanning',color:'#7f1d1d',symbol:'×'},SCANNED:{label:'Scanned',color:'#15803d',symbol:'✓'},NO_COVERAGE:{label:'No usable data',color:'#334155',symbol:'×'}} as const;
export function scanAreaMessage(area:DiscoveryCoverageProperties|null|undefined,visibleCandidates?:number,filtered=false):string {
  if(!area)return 'No discovery survey is registered in this view.';
  if(area.stage==='NOT_SCANNED')return 'Not scanned by the current scanner revision. Older results remain available in Scanner history.';
  if(area.stage==='AWAITING_DATA')return 'Not scanned yet. Usable source files have not arrived for this area.';
  if(area.stage==='WAITING_PUBLICATION')return 'Scan outputs are retained. Map layers are waiting to be published.';
  if(area.stage==='PUBLISHING')return 'The worker is building and publishing map layers for these cells.';
  if(area.stage==='READY')return 'Available inputs are scanned and their layers are published. Source measurements below still show gaps and unmeasured areas.';
  if(area.stage==='PREPARING')return 'Source files are downloaded. Source registration and scan setup must finish before scanning can start.';
  if(area.stage==='DOWNLOADING')return 'The last worker report was downloading source files for this area. Its lease can remain after the worker stops.';
  if(area.stage==='VALIDATING')return 'The last worker report was verifying or storing downloaded files. Source registration is still pending.';
  if(area.scans.total===0)return area.stage==='NO_COVERAGE'?'No usable discovery inputs are available here.':'Not scanned yet. Source data is being acquired across the mainland.';
  if(area.stage==='SKIPPED')return 'These cells were excluded before prediction scanning. Select an area to see why.';
  if(area.stage==='NO_COVERAGE')return 'The source has no usable pixels here. These cells are not retrying.';
  if(area.scans.completed===0&&!area.updating)return 'Not scanned yet. Registered scans are waiting or running.';
  return 'Coverage describes processed source areas. Candidate review and field confirmation are separate.';
}
export function discoveryHeadline(progress:DiscoveryProgress):string {
  if(progress.active[0]?.kind==='PUBLISH_MAP_LAYERS')return 'Publishing map layers';
  if(progress.paused)return 'Mainland survey paused';
  if(progress.automaticProgressionPaused)return 'Automatic progression paused';
  const active=progress.active[0];
  if(active)return active.kind==='REFRESH_PRIORITIES'?'Evaluating priority rules':active.kind==='REGISTER_SOURCE'?'Registering downloaded sources':active.kind==='TRAIN'?'Training discovery model':active.kind==='EVALUATE'?'Evaluating discovery model':scanStages[active.stage].label;
  if(progress.acquisition.needsAttention)return 'Some areas need attention';
  if(progress.scans.retrying||progress.acquisition.retrying)return 'Retry scheduled';
  if(progress.scans.queued||progress.acquisition.awaiting||progress.acquisition.preparing||progress.acquisition.downloading)return 'Waiting for a worker';
  if(!progress.automaticScanning)return 'Manual selections only';
  return progress.scans.completed?'Available scans completed':'Survey not configured';
}
export function scanFailure(code:string|null):string {
  if(!code)return '';
  if(code==='download_budget')return 'Source files exceed this acquisition plan’s download allowance. An administrator must review the recorded size and increase the allowance before retrying.';
  if(code.toUpperCase()==='WATER_SNAPSHOT_REQUIRED')return 'Inland-water coverage must be imported and verified before scanning. Ask an administrator to update the source data.';
  if(code==='POINT_CLOUD_SOURCE_REQUIRED')return 'Original LAZ points are required. Ask an administrator to acquire or register the point-cloud source.';
  if(code==='POINT_DENSITY_BOUND'||code==='POINT_DECODE_TIME_BOUND')return 'Point data exceeds the scan limit. An administrator must review the source before retrying.';
  if(code==='SCAN_RASTER_UNAVAILABLE')return 'The scan has no retained raster to publish. This cell needs attention.';
  if(code==='PARTIAL_USABLE_DATA')return 'Available results are ready; another input was skipped or had no usable pixels.';
  if(code==='OUTSIDE_MAINLAND')return 'Skipped: the cell lies outside mainland land coverage.';
  if(code==='GEOLOGY_UNSUITABLE_CELL')return 'Skipped before prediction: the entire cell has unsuitable mapped geological context.';
  if(code==='NO_VALID_SOURCE_PIXELS')return 'No usable source pixels in this cell. This is a final outcome; no retry is scheduled.';
  if(code==='internal_failure')return 'The download worker stopped unexpectedly. Verified files are retained; an administrator must review the failure.';
  if(code.startsWith('dependency_'))return 'A service required by the download worker was unavailable or rejected the request. Verified files are retained.';
  if(code==='provider_timeout'||code==='provider_transport_failed'||code==='provider_unavailable')return 'The source provider could not be reached reliably. Verified files are retained.';
  if(code==='invalid_response')return 'A source or service response did not match the expected format. The worker stopped safely.';
  if(/lease|PAUSED/u.test(code))return 'Work was interrupted and will resume automatically.';
  if(/provider|download|dgt_|range/u.test(code))return 'Source data could not be retrieved or verified.';
  return 'The scan could not finish. Completed results are retained.';
}

/** Short map-key copy; worker reports are not promoted to live activity. */
export const scanLegendStages={
  NOT_SCANNED:{label:'Unscanned · current scanner',help:'Not scanned by the current scanner revision. Older results may remain in Scanner history.'},
  READY:{label:'Ready · layers available',help:'Available inputs are scanned and map layers are published. Data gaps may remain.'},
  PUBLISHING:{label:'Publishing layers',help:'Scan results are being turned into map layers.'},
  WAITING_PUBLICATION:{label:'Scanned · awaiting publication',help:'Scan results are retained; their map layers are not published yet.'},
  SCANNING:{label:'Scanning now',help:'The current worker reports an active scan.'},
  DOWNLOADING:{label:'Last reported: downloading',help:'The last worker report was downloading source data. This does not confirm that the worker is still running.'},
  QUEUED:{label:'Queued for scanning',help:'The scan is waiting for a worker.'},
  PARTIAL:{label:'Partly processed',help:'Some inputs are processed; others are pending or unavailable.'},
  AWAITING_DATA:{label:'Waiting for source data',help:'Usable source files have not arrived for this area.'},
} as const;
