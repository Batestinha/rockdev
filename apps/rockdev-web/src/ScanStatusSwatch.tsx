import {scanCoverageStyle} from './discovery-coverage-layer.js';
import type {scanStages} from './discovery-progress.js';

export function ScanStatusSwatch({stage}:{stage:keyof typeof scanStages}) {
  const style=scanCoverageStyle(stage);
  return <svg className="scan-status-swatch" width="24" height="18" viewBox="0 0 24 18" aria-hidden="true">
    <rect x="1" y="1" width="22" height="16" fill={style.color} fillOpacity={style.opacity} stroke="#334155" strokeWidth="1"/>
    {style.pattern!=='none'?<path stroke={style.color} strokeWidth="1.5" opacity=".65" fill="none" d={style.pattern==='vertical'?'M7 2v14 M15 2v14':
      style.pattern==='horizontal'?'M2 6h20 M2 12h20':style.pattern==='diagonal'?'M2 10l8-8 M8 16L22 2 M20 16l2-2':
      style.pattern==='cross'?'M3 3l18 12 M3 15L21 3':'M6 5h2 M14 5h2 M6 12h2 M14 12h2'}/>:null}
    {style.dashed||['SCANNING','DOWNLOADING','VALIDATING'].includes(stage)?<rect x="1" y="1" width="22" height="16" fill="none" stroke={style.color}
      strokeWidth={style.dashed?2:3} strokeDasharray={style.dashed?'3 3':undefined}/>:null}
  </svg>;
}
