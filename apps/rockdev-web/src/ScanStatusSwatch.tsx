import {scanCoverageStyle} from './discovery-coverage-layer.js';
import type {scanStages} from './discovery-progress.js';

export function ScanStatusSwatch({stage}:{stage:keyof typeof scanStages}) {
  const style=scanCoverageStyle(stage);
  return <svg className="scan-status-swatch" width="24" height="18" viewBox="0 0 24 18" aria-hidden="true">
    <rect x="1" y="1" width="22" height="16" fill={style.color} fillOpacity={style.opacity} stroke="#334155" strokeWidth="1"/>
    {style.dashed||stage==='SCANNING'?<rect x="1" y="1" width="22" height="16" fill="none" stroke={style.color}
      strokeWidth={stage==='SCANNING'?3:2} strokeDasharray={style.dashed?'3 3':undefined}/>:null}
  </svg>;
}
