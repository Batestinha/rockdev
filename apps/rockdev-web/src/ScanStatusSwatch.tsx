import {scanCoverageStyle} from './discovery-coverage-layer.js';
import type {scanStages} from './discovery-progress.js';

export function ScanStatusSwatch({stage}:{stage:keyof typeof scanStages}) {
  const style=scanCoverageStyle(stage);
  return <svg className="scan-status-swatch" width="24" height="18" viewBox="0 0 24 18" aria-hidden="true">
    <rect x="2" y="2" width="20" height="14" fill={style.color} fillOpacity={style.opacity} stroke="#fff" strokeWidth="4"/>
    <rect x="2" y="2" width="20" height="14" fill="none" stroke={style.borderColor} strokeWidth={Math.min(3,style.borderWidth)}/>
  </svg>;
}
