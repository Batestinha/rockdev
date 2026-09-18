import {Button,Segmented,Select,Slider,Switch,Typography} from 'antd';
import type {DiscoveryMapMarker,DiscoveryCoverageMode} from '@topomare/rockdev-contracts';
import {candidateGroupPresentation,candidatePresentation} from './presentation-registry.js';
import {DiscoveryCandidateSymbol} from './DiscoveryCandidateSymbol.js';
export function WorkflowLayerControls({placesVisible,onPlacesVisible,detectorVisible,onDetectorVisible,detectorAvailable,detectorMessage,
  detectorKind,onDetectorKind,onDetectorRefresh,coverageVisible,onCoverageVisible,coverageMode,onCoverageMode,coverageOpacity,onCoverageOpacity}:{
  placesVisible:boolean;onPlacesVisible:(v:boolean)=>void;detectorVisible:boolean;onDetectorVisible:(v:boolean)=>void;
  detectorAvailable:boolean;detectorMessage?:string;detectorKind?:DiscoveryMapMarker['candidateKind'];
  onDetectorKind:(v:DiscoveryMapMarker['candidateKind']|undefined)=>void;onDetectorRefresh:()=>void;
  coverageVisible:boolean;onCoverageVisible:(v:boolean)=>void;coverageMode:DiscoveryCoverageMode;onCoverageMode:(v:DiscoveryCoverageMode)=>void;
  coverageOpacity:number;onCoverageOpacity:(v:number)=>void;
}) {
  return <>
    <div className="raster-layer-row"><div className="map-tool-toggle"><Typography.Text strong>Development places</Typography.Text>
      <Switch size="small" aria-label="Show development places" checked={placesVisible} onChange={onPlacesVisible}/></div></div>
    <div className="raster-layer-row"><div className="map-tool-toggle"><Typography.Text strong>Boulder discovery</Typography.Text>
      <Switch size="small" aria-label="Show discovery candidates" checked={detectorAvailable&&detectorVisible} disabled={!detectorAvailable} onChange={onDetectorVisible}/></div>
      {detectorVisible?<details><summary>Candidate types</summary><Select allowClear aria-label="Candidate kind" placeholder="All candidate kinds" value={detectorKind??null}
        onChange={onDetectorKind} className="site-detail-stack" options={Object.values(candidateGroupPresentation).map(group=>({label:group.label,
          options:group.kinds.map(kind=>({value:kind,label:<span className="discovery-kind-option"><DiscoveryCandidateSymbol kind={kind} size={28}/>{candidatePresentation[kind].label}</span>}))}))}/>
        <Typography.Text type="secondary">Boulders and short cliffs: 2–10 m. Rockfall source cliffs: over 20 m.</Typography.Text></details>:null}
      {detectorMessage?<div id="detector-layer-message" role="status">{detectorMessage}<Button type="link" size="small" disabled={!detectorAvailable} aria-label="Refresh discovery candidates" onClick={onDetectorRefresh}>Refresh</Button></div>:null}
    </div>
    <div className="raster-layer-row"><div className="map-tool-toggle"><Typography.Text strong>Scan coverage</Typography.Text>
      <Switch size="small" aria-label="Show scan coverage" checked={coverageVisible} onChange={onCoverageVisible}/></div>
      {coverageVisible?<><Segmented aria-label="Coverage source" value={coverageMode} onChange={onCoverageMode}
        options={[{value:'COMBINED',label:'Combined'},{value:'LIDAR',label:'LiDAR'},{value:'VISUAL',label:'Imagery'}]}/>
        <label>Coverage opacity<Slider min={0} max={100} value={Math.round(coverageOpacity*100)} ariaLabelForHandle="Scan coverage opacity" onChange={v=>onCoverageOpacity(v/100)}/></label></>:null}
    </div>
  </>;
}
