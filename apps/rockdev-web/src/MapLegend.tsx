import { BodyText, Button, Slider, Switch } from "@topomare/ui";
import {POI_CATEGORIES} from './map-annotations.js';
import {OUTDOOR_DIFFICULTIES,OUTDOOR_NEUTRAL,OUTDOOR_VISIBILITY,OUTDOOR_LANDSCAPES,OUTDOOR_VIA_FERRATA,type RockdevPoiCategory} from '@topomare/rockdev-contracts';
import {useEffect,useRef,useState,type ReactNode} from 'react';

import type {DiscoveryCoverageMode,DiscoveryMapMarker,MapLayerDescriptor} from '@topomare/rockdev-contracts';
import {scanStages} from './discovery-progress.js';
import {ScanStatusSwatch} from './ScanStatusSwatch.js';
import {mapVectorKinds,type MapVectorKind,type MapVectorStage} from './map-vector-filter.js';
import {MapObjectKey} from './MapObjectKey.js';
import {candidateArtwork} from './place-artwork.js';
import {candidateStatusPresentation,lifecyclePresentation,trailPresentation} from './presentation-registry.js';
import {MapBehaviorKey} from './MapBehaviorKey.js';
import {LEGEND_LIFECYCLE_DESCRIPTION,LegendHelp} from '@topomare/rockexplorer';
import {mapControlSessionStorage,readMapControlPreferences,writeMapControlPreferences,type MapControlSection} from './map-control-preferences.js';
import {DEFAULT_CONTAINER_BOUNDARY_COLORS,type ContainerBoundaryColors} from '@topomare/rockdev-contracts';
import {useLanguage} from './language.js';
import {OfficialRouteSwatch} from './OfficialRoutesLegend.js';

import {MapLayers} from "@topomare/rockexplorer";
export interface MapLegendControls {
  poiCategories?:readonly string[];onPoiCategoryChange?:(category:RockdevPoiCategory,enabled:boolean)=>void;preferenceError?:string|undefined;
  open:boolean;onOpenChange:(open:boolean)=>void;view:ReactNode;
  candidatesAvailable:boolean;candidateMessage?:string;onCandidatesRefresh:()=>void;
  vectorKinds:readonly MapVectorKind[];vectorStages:readonly MapVectorStage[];
  onVectorKindsChange:(kinds:MapVectorKind[])=>void;onVectorStagesChange:(stages:MapVectorStage[])=>void;
  showBustedSearchAreas?:boolean;onShowBustedSearchAreas?:(visible:boolean)=>void;
  showBustedOpportunities?:boolean;onShowBustedOpportunities?:(visible:boolean)=>void;
  archiveFilter?:ReactNode;characteristicFilters?:ReactNode;characteristicFilterCount?:number;
  onCoverageVisible:(visible:boolean)=>void;coverageMode:DiscoveryCoverageMode;onCoverageMode:(mode:DiscoveryCoverageMode)=>void;
  coverageOpacity:number;onCoverageOpacity:(opacity:number)=>void;
  namesEnabled:boolean;onNamesEnabled:(visible:boolean)=>void;
  roadsEnabled?:boolean;roadsAvailable?:boolean;onRoadsEnabled?:(visible:boolean)=>void;
  trailsEnabled:boolean;trailsAvailable:boolean;onTrailsEnabled:(visible:boolean)=>void;
  viaFerratasEnabled?:boolean;onViaFerratasEnabled?:(visible:boolean)=>void;officialRoutes?:ReactNode;
  poisEnabled:boolean;poisAvailable:boolean;onPoisEnabled:(visible:boolean)=>void;
  approachesEnabled?:boolean;onApproachesEnabled?:(visible:boolean)=>void;
  parkingEnabled?:boolean;onParkingEnabled?:(visible:boolean)=>void;
  zoom:number;rasters:ReactNode;datasets:ReactNode;
}
export function MapLegend({controls,credits,scanCoverage=false,scanCellSize,...rest}:{controls?:MapLegendControls;credits?:ReactNode;scanCoverage?:boolean;scanCellSize?:number;[key:string]:unknown}){
  const {t,dateLocale}=useLanguage();
  // MapLayers unmounts its contents while closed. Keep Analysis in the
  // same per-tab control preferences as the Layers disclosure.
  const [analysisOpen,setAnalysisOpen]=useState(()=>readMapControlPreferences(mapControlSessionStorage()).sections.analysis);
  function changeAnalysis(open:boolean){
    if(open===analysisOpen)return;
    const storage=mapControlSessionStorage();
    setAnalysisOpen(open);
    writeMapControlPreferences(storage,{sections:{...readMapControlPreferences(storage).sections,analysis:open}});
  }
  if(!controls)return <><BodyText strong>{t('Rock features')}</BodyText><LegendHelp label={t('Development stages')}>{t(LEGEND_LIFECYCLE_DESCRIPTION)}</LegendHelp><MapObjectKey kinds={mapVectorKinds} places={rest.places===true} candidates={rest.candidates===true}/>{Object.values(rest.candidates?candidateStatusPresentation:lifecyclePresentation).map(item=><span className="legend-row" key={item.label}><span className="legend-symbol" style={{background:item.color}}>{item.glyph}</span>{t(item.label)}</span>)}<MapBehaviorKey/></>;
  return <MapLayers controls={{...controls,credits,extensions:<>
    <details className="legend-control-group" data-map-control-section="analysis" open={analysisOpen}
      onToggle={event=>changeAnalysis(event.currentTarget.open)}><summary>{t('Analysis')}</summary>
      <div className="map-tool-toggle"><BodyText>{t('Scan coverage')}</BodyText><Switch size="small" aria-label={t('Show scan coverage')} checked={scanCoverage} onChange={controls.onCoverageVisible} /></div>
      {scanCoverage?<><Slider min={0} max={100} value={Math.round(controls.coverageOpacity*100)} aria-label={t('Scan coverage opacity')} onChange={v=>controls.onCoverageOpacity(v/100)} />
        {(['NOT_SCANNED','READY','PUBLISHING','WAITING_PUBLICATION','SCANNING','DOWNLOADING','QUEUED','PARTIAL','AWAITING_DATA'] as const).map(stage=><span className="legend-row" key={stage}><ScanStatusSwatch stage={stage}/>{t(scanStages[stage].label)}</span>)}
        <p>{scanCellSize&&scanCellSize!==512?t('{size} m summaries. Zoom in for 512 × 512 m cells.',{size:scanCellSize.toLocaleString(dateLocale)}):t('512 × 512 m scan cells.')}</p></>:null}
      {controls.candidateMessage?<div role="status">{t(controls.candidateMessage)}<Button variant="link" disabled={!controls.candidatesAvailable} aria-label={t('Refresh discovery candidates')} onClick={controls.onCandidatesRefresh}>{t('Refresh')}</Button></div>:null}
    </details>
  </>}}/>;
}
