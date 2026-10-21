import {POI_CATEGORIES} from './map-annotations.js';
import {OUTDOOR_DIFFICULTIES,OUTDOOR_NEUTRAL,OUTDOOR_VISIBILITY,OUTDOOR_LANDSCAPES,OUTDOOR_VIA_FERRATA,type RockdevPoiCategory} from '@topomare/rockdev-contracts';
import {useEffect,useRef,useState,type ReactNode} from 'react';
import {Button,Checkbox,Slider,Switch,Typography} from 'antd';
import type {DiscoveryCoverageMode,DiscoveryMapMarker,MapLayerDescriptor} from '@topomare/rockdev-contracts';
import {MapVectorSymbol} from './MapVectorSymbol.js';
import {scanStages} from './discovery-progress.js';
import {ScanStatusSwatch} from './ScanStatusSwatch.js';
import {mapVectorKinds,mapVectorKindGroups,type MapVectorKind,type MapVectorStage} from './map-vector-filter.js';
import {candidateStatusPresentation,lifecyclePresentation,trailPresentation} from './presentation-registry.js';
import {MapBehaviorKey} from './MapBehaviorKey.js';
import {mapControlSessionStorage,readMapControlPreferences,writeMapControlPreferences,type MapControlSection} from './map-control-preferences.js';
import {DEFAULT_CONTAINER_BOUNDARY_COLORS,type ContainerBoundaryColors} from '@topomare/rockdev-contracts';
import {useLanguage} from './language.js';
import {OfficialRouteSwatch} from './OfficialRoutesLegend.js';

export interface MapLegendControls {
  poiCategories?:readonly string[];onPoiCategoryChange?:(category:RockdevPoiCategory,enabled:boolean)=>void;preferenceError?:string|undefined;
  open:boolean;onOpenChange:(open:boolean)=>void;view:ReactNode;
  candidatesAvailable:boolean;candidateMessage?:string;onCandidatesRefresh:()=>void;
  vectorKinds:readonly MapVectorKind[];vectorStages:readonly MapVectorStage[];
  onVectorKindsChange:(kinds:MapVectorKind[])=>void;onVectorStagesChange:(stages:MapVectorStage[])=>void;
  showBustedSearchAreas?:boolean;onShowBustedSearchAreas?:(visible:boolean)=>void;
  archiveFilter?:ReactNode;characteristicFilters?:ReactNode;characteristicFilterCount?:number;
  onCoverageVisible:(visible:boolean)=>void;coverageMode:DiscoveryCoverageMode;onCoverageMode:(mode:DiscoveryCoverageMode)=>void;
  coverageOpacity:number;onCoverageOpacity:(opacity:number)=>void;
  namesEnabled:boolean;onNamesEnabled:(visible:boolean)=>void;
  roadsEnabled?:boolean;roadsAvailable?:boolean;onRoadsEnabled?:(visible:boolean)=>void;
  trailsEnabled:boolean;trailsAvailable:boolean;onTrailsEnabled:(visible:boolean)=>void;
  viaFerratasEnabled?:boolean;onViaFerratasEnabled?:(visible:boolean)=>void;officialRoutes?:ReactNode;
  poisEnabled:boolean;poisAvailable:boolean;onPoisEnabled:(visible:boolean)=>void;
  approachesEnabled?:boolean;onApproachesEnabled?:(visible:boolean)=>void;
  zoom:number;rasters:ReactNode;datasets:ReactNode;
}
function vectorSymbol(kind:MapVectorKind){return <MapVectorSymbol kind={kind}/>;}
export function MapLegend({trails=false,pois=false,outdoor=false,scanCoverage=false,scanCellSize,candidates=false,candidateKind,places=false,rasters=[],draftMarker=false,selection=false,controls,credits,containerColors=DEFAULT_CONTAINER_BOUNDARY_COLORS}:{
  trails?:boolean;pois?:boolean;outdoor?:boolean;scanCoverage?:boolean;scanCellSize?:number;candidates?:boolean;candidateKind?:DiscoveryMapMarker['candidateKind'];places?:boolean;
  rasters?:readonly MapLayerDescriptor[];draftMarker?:boolean;selection?:boolean;controls?:MapLegendControls;credits?:ReactNode;containerColors?:ContainerBoundaryColors;
}){
  const {t,dateLocale}=useLanguage();
  const [sections,setSections]=useState(()=>readMapControlPreferences(mapControlSessionStorage()).sections);
  const details=useRef<HTMLDetailsElement>(null);
  useEffect(()=>{if(controls&&details.current&&details.current.open!==controls.open)details.current.open=controls.open;
  },[controls?.open]);
  const updateSection=(key:MapControlSection,open:boolean)=>setSections(current=>{if(current[key]===open)return current;
    const next={...current,[key]:open};writeMapControlPreferences(mapControlSessionStorage(),{sections:next});return next;});
  const section=(key:MapControlSection,title:string,content:ReactNode,summary?:string)=>
    <details data-map-control-section={key} aria-label={t(title)} className={key==='characteristics'?'legend-characteristic-filters':'legend-control-group'} open={sections[key]}
      onToggle={event=>updateSection(key,event.currentTarget.open)}><summary>{t(title)}{summary?<small> · {summary}</small>:null}</summary>{content}</details>;
  const selectedKinds=controls?.vectorKinds??mapVectorKinds.filter(kind=>places||candidates&&(!candidateKind||candidateKind===kind));
    const scanKey=scanCoverage?<><div className="legend-scan-stages">{(['NOT_SCANNED','READY','PUBLISHING','WAITING_PUBLICATION','SCANNING','DOWNLOADING','QUEUED','PARTIAL','AWAITING_DATA'] as const).map(stage=>
    <span className="legend-row" key={stage}><ScanStatusSwatch stage={stage}/>{t(scanStages[stage].label)}</span>)}</div>
    <p>{scanCellSize&&scanCellSize!==512?t('{size} m summaries. Zoom in for 512 × 512 m cells.',{size:scanCellSize.toLocaleString(dateLocale)}):t('512 × 512 m scan cells.')}</p></>:null;
  return <details ref={details} open={controls?.open} className="rockdev-map-legend" aria-label={t('Map legend and controls')}
    onToggle={event=>{if(controls&&event.currentTarget.open!==controls.open)controls.onOpenChange(event.currentTarget.open);}}>
    <summary>{t(controls?'Layers':'Map & layers')}</summary><div className="map-legend-content">
      {controls?<>
        <section className="legend-control-section" aria-label={t('Map view')}><Typography.Text strong>{t('Map view')}</Typography.Text>{controls.view}</section>
        {section('paths','Paths & access',<>
          {controls.onApproachesEnabled?<div className="map-tool-toggle"><Typography.Text>{t('Approach paths · Rockdev')}</Typography.Text><Switch aria-label={t('Show approach paths')} checked={!!controls.approachesEnabled} onChange={controls.onApproachesEnabled}/></div>:null}
          {controls.roadsAvailable?<div className="map-tool-toggle"><Typography.Text>{t('Roads · OpenStreetMap')}</Typography.Text><Switch aria-label={t("Show OSM roads")} checked={!!controls.roadsEnabled} disabled={!controls.roadsAvailable} onChange={visible=>controls.onRoadsEnabled?.(visible)}/></div>:null}
          {controls.trailsAvailable?<div className="map-tool-toggle"><Typography.Text>{t('Trails · OpenStreetMap')}</Typography.Text><Switch aria-label={t("Show OSM trails")} checked={controls.trailsEnabled} disabled={!controls.trailsAvailable} onChange={controls.onTrailsEnabled}/></div>:null}
          {controls.officialRoutes}
          {controls.trailsAvailable&&controls.onViaFerratasEnabled?<div className="map-tool-toggle"><Typography.Text>{t('Via ferrata · OpenStreetMap')}</Typography.Text><Switch aria-label={t('Show via ferratas')} checked={controls.viaFerratasEnabled===true} onChange={controls.onViaFerratasEnabled}/></div>:null}
        </>,[controls.approachesEnabled&&t('Approach paths'),controls.trailsEnabled&&t('Trails'),controls.roadsEnabled&&t('Roads')].filter(Boolean).join(', ')||t('None'))}
        {section('environment','Environment',<>
          <div className="map-tool-toggle"><Typography.Text>{t('OSM labels')}</Typography.Text><Switch aria-label={t('Show OSM labels')} checked={controls.namesEnabled} onChange={controls.onNamesEnabled}/></div>
          {controls.poisAvailable?<div className="map-tool-toggle"><Typography.Text>{t('OSM points of interest')}</Typography.Text><Switch aria-label={t('Show OSM points of interest')} checked={controls.poisEnabled} disabled={!controls.poisAvailable} onChange={controls.onPoisEnabled}/></div>:null}
          {controls.poisAvailable&&controls.onPoiCategoryChange?<div aria-label={t('POI categories')}>{POI_CATEGORIES.map(category=><label className="legend-filter-row legend-poi-category" key={category.value}>
            <Checkbox aria-label={t(category.label)} checked={controls.poiCategories?.includes(category.value)??false} onChange={event=>controls.onPoiCategoryChange?.(category.value,event.target.checked)}/><span>{t(category.label)}</span></label>)}</div>:null}
          {controls.preferenceError?<p role="status">{controls.preferenceError}</p>:null}
          {controls.rasters}
          {controls.datasets}
        </>,[...rasters.map(layer=>t(layer.title)),controls.poisEnabled&&t('POIs')].filter(Boolean).join(', ')||t('None'))}
        {section('analysis','Analysis',<>
          <div className="map-tool-toggle"><Typography.Text>{t('Scan coverage')}</Typography.Text><Switch aria-label={t('Show scan coverage')} checked={scanCoverage} onChange={controls.onCoverageVisible}/></div>
          {scanCoverage?<><Slider min={0} max={100} value={Math.round(controls.coverageOpacity*100)} ariaLabelForHandle={t('Scan coverage opacity')} onChange={value=>controls.onCoverageOpacity(value/100)}/>{scanKey}</>:null}
          {controls.candidateMessage?<div role="status">{t(controls.candidateMessage)}<Button type="link" disabled={!controls.candidatesAvailable} aria-label={t('Refresh discovery candidates')} onClick={controls.onCandidatesRefresh}>{t('Refresh')}</Button></div>:null}
        </>,[scanCoverage&&t('Scan coverage')].filter(Boolean).join(', ')||t('None'))}
        {controls.onShowBustedSearchAreas?<div className="map-tool-toggle">
          <Typography.Text>{t('Show busted search areas')}</Typography.Text>
          <Switch aria-label={t('Show busted search areas')} checked={controls.showBustedSearchAreas===true} onChange={controls.onShowBustedSearchAreas}/>
        </div>:null}
        <Typography.Text type="secondary">{t('Which places and candidates appear is set in Filters.')}</Typography.Text>
      </>:<>
        {places||candidates?<section><Typography.Text strong>{t('Rock features')}</Typography.Text>
          <p>{t('The picture and ring colour identify the object. The small badge shows its review or lifecycle stage.')}</p>
          {mapVectorKindGroups.filter(group=>group.kinds.some(kind=>selectedKinds.includes(kind))).map(group=><span className="legend-row" key={group.id}>{vectorSymbol(group.id)}{t(group.label)}</span>)}
          {(candidates?Object.values(candidateStatusPresentation):Object.values(lifecyclePresentation)).map(item=><span className="legend-row" key={item.label}><span className="legend-symbol" style={{background:item.color}}>{item.glyph}</span>{t(item.label)}</span>)}
          <MapBehaviorKey/></section>:null}
        {rasters.map(layer=><section key={layer.id}><Typography.Text strong>{layer.title}</Typography.Text>{layer.legend.map(stop=><span key={stop.value}><i style={{background:stop.color}}/>{stop.value}{layer.units}</span>)}</section>)}
        {trails&&outdoor?<OutdoorMapKey/>:trails?<section>{Object.values(trailPresentation).map(item=><span className="legend-row" key={item.label}><span className="legend-line" style={{borderColor:item.color,borderTopStyle:item.dash[1]?'dashed':'solid'}}/>{t(item.label)}</span>)}</section>:null}
        {pois?<p>{t('Outdoor landmarks, parking, facilities, food and accommodation. More appear as you zoom in.')}</p>:null}{scanKey}
      </>}
      {selection?<div className="legend-row"><span className="legend-outline" style={{borderColor:'#facc15'}}/>{t('Selected priority cells')}</div>:null}
      {draftMarker?<div className="legend-row"><span className="legend-symbol" style={{background:'#f97316'}}>⌖</span>{t('Draft marker')}</div>:null}
      {credits}
    </div></details>;
}

function OutdoorMapKey(){
  const {t}=useLanguage();
  return (<div aria-label={t('Outdoor map key')}>
            <details><summary>{t('Landscape colours & symbols')}</summary>
              {OUTDOOR_LANDSCAPES.map(landscape=><span className="legend-row" key={landscape.id}>
                <svg width="34" height="26" viewBox="0 0 34 26" aria-hidden="true">
                  <rect width="34" height="26" rx="3" fill={landscape.color}/>
                  <path transform="translate(7 3)" d={landscape.path} fill="none" stroke={landscape.ink} strokeWidth="1.15" strokeLinecap="round" strokeLinejoin="round"/>
                </svg>{t(landscape.label)}</span>)}
              <p>{t('Landscape symbols appear as you zoom in on the topographic map. They describe mapped land cover.')}</p>
            </details>
            {[...OUTDOOR_DIFFICULTIES,{tag:'unknown',label:'Unrated path',color:OUTDOOR_NEUTRAL}].map(item=><span className="legend-row" key={item.tag}><span className="legend-line" style={{borderColor:item.color}}/>{t(item.label)}</span>)}
            <span className="legend-row"><span className="legend-line" style={{borderColor:OUTDOOR_VIA_FERRATA.color}}/>{t(OUTDOOR_VIA_FERRATA.label)}</span>
            <span className="legend-row"><OfficialRouteSwatch/>{t('Official routes')}</span>
            {Object.entries(OUTDOOR_VISIBILITY).map(([name,dash])=><span className="legend-row" key={name}><svg width="34" height="12" aria-hidden="true"><path d="M0 6H34" stroke={OUTDOOR_NEUTRAL} strokeWidth="2" strokeDasharray={dash.join(' ')}/></svg>{t('Trail visibility: {value}',{value:t(name)})}</span>)}
            <p>{t('Width indicates road or path scale. The outer pattern shows track quality; the centre pattern shows trail visibility. Missing tags remain unknown.')}</p>
            <p>{t('Brown contours show elevations in metres. Restrictions and difficulty colours describe mapped tags; they do not guarantee access or route suitability.')}</p>
          </div>);
}
