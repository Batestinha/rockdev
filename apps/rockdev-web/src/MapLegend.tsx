import {useEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {Button,Checkbox,Slider,Switch,Typography} from 'antd';
import type {DiscoveryCoverageMode,DiscoveryMapMarker,MapLayerDescriptor} from '@topomare/rockdev-contracts';
import {PlaceSymbol} from './PlaceSymbol.js';
import {DiscoveryCandidateSymbol} from './DiscoveryCandidateSymbol.js';
import {scanStages} from './discovery-progress.js';
import {ScanStatusSwatch} from './ScanStatusSwatch.js';
import {mapVectorKinds,mapVectorStages,type MapVectorKind,type MapVectorStage} from './map-vector-filter.js';
import {candidateStatusPresentation,lifecyclePresentation,trailPresentation} from './presentation-registry.js';
import {MapBehaviorKey} from './MapBehaviorKey.js';
import {readMapControlPreferences,writeMapControlPreferences,reopenedMapControlSections,type MapControlSection} from './map-control-preferences.js';
import {CONTAINER_BOUNDARY_COLORS} from './container-footprint-style.js';
import {useLanguage} from './language.js';

export interface MapLegendControls {
  open:boolean;onOpenChange:(open:boolean)=>void;view:ReactNode;
  candidatesAvailable:boolean;candidateMessage?:string;onCandidatesRefresh:()=>void;
  vectorKinds:readonly MapVectorKind[];vectorStages:readonly MapVectorStage[];
  onVectorKindsChange:(kinds:MapVectorKind[])=>void;onVectorStagesChange:(stages:MapVectorStage[])=>void;
  archiveFilter?:ReactNode;characteristicFilters?:ReactNode;characteristicFilterCount?:number;
  onCoverageVisible:(visible:boolean)=>void;coverageMode:DiscoveryCoverageMode;onCoverageMode:(mode:DiscoveryCoverageMode)=>void;
  coverageOpacity:number;onCoverageOpacity:(opacity:number)=>void;
  roadsEnabled?:boolean;roadsAvailable?:boolean;onRoadsEnabled?:(visible:boolean)=>void;
  trailsEnabled:boolean;trailsAvailable:boolean;onTrailsEnabled:(visible:boolean)=>void;
  poisEnabled:boolean;poisAvailable:boolean;onPoisEnabled:(visible:boolean)=>void;
  approachesEnabled?:boolean;onApproachesEnabled?:(visible:boolean)=>void;
  zoom:number;rasters:ReactNode;tools:ReactNode;editingActive?:boolean;
}
const vectorLabels:Record<MapVectorKind,string>={BOULDER:'Boulder',LOW_CLIFF:'Short cliff',CLIFF_TO_APRON:'Rockfall area',SECTOR:'Sector',AREA:'Area',REGION:'Region'};
function vectorSymbol(kind:MapVectorKind){return kind==='SECTOR'||kind==='AREA'||kind==='REGION'?<PlaceSymbol kind={kind} lifecycle="DEVELOPMENT_STARTED"/>:<DiscoveryCandidateSymbol kind={kind}/>;}
function toggle<T extends string>(values:readonly T[],value:T,checked:boolean):T[]{return checked?[...new Set([...values,value])]:values.filter(item=>item!==value);}
export function MapLegend({trails=false,pois=false,scanCoverage=false,scanCellSize,candidates=false,candidateKind,places=false,rasters=[],draftMarker=false,selection=false,controls}:{
  trails?:boolean;pois?:boolean;scanCoverage?:boolean;scanCellSize?:number;candidates?:boolean;candidateKind?:DiscoveryMapMarker['candidateKind'];places?:boolean;
  rasters?:readonly MapLayerDescriptor[];draftMarker?:boolean;selection?:boolean;controls?:MapLegendControls;
}){
  const {t,dateLocale}=useLanguage();
  const [sections,setSections]=useState(()=>readMapControlPreferences(typeof localStorage==='undefined'?undefined:localStorage).sections);
  const details=useRef<HTMLDetailsElement>(null);
  useEffect(()=>{if(controls&&details.current&&details.current.open!==controls.open)details.current.open=controls.open;
    if(controls?.open)setSections(current=>reopenedMapControlSections(current,
      window.matchMedia('(max-width: 800px), (max-width: 1000px) and (max-height: 500px)').matches));
  },[controls?.open]);
  const updateSection=(key:MapControlSection,open:boolean)=>setSections(current=>{if(current[key]===open)return current;
    const next={...current,[key]:open};writeMapControlPreferences(localStorage,{sections:next});return next;});
  const section=(key:MapControlSection,title:string,content:ReactNode,summary?:string)=>
    <details data-map-control-section={key} aria-label={t(title)} className={key==='characteristics'?'legend-characteristic-filters':'legend-control-group'} open={sections[key]||Boolean(key==='tools'&&(draftMarker||controls?.editingActive))}
      onToggle={event=>updateSection(key,event.currentTarget.open)}><summary>{t(title)}{summary?<small> · {summary}</small>:null}</summary>{content}</details>;
  const selectedKinds=controls?.vectorKinds??mapVectorKinds.filter(kind=>places||candidates&&(!candidateKind||candidateKind===kind));
  const selectedStages=controls?.vectorStages??mapVectorStages,onKindsChange=controls?.onVectorKindsChange,onStagesChange=controls?.onVectorStagesChange;
  const objectFilters=useMemo(()=>onKindsChange?<>
    <div className="legend-filter-heading"><Button type="link" size="small" onClick={()=>onKindsChange([...mapVectorKinds])}>{t('All')}</Button><Button type="link" size="small" onClick={()=>onKindsChange([])}>{t('None')}</Button></div>
    <div className="legend-vector-filters">{mapVectorKinds.map(kind=><label className="legend-filter-row" key={kind}>
      <Checkbox aria-label={t('Show {kind} objects',{kind:t(vectorLabels[kind])})} checked={selectedKinds.includes(kind)} onChange={event=>onKindsChange(toggle(selectedKinds,kind,event.target.checked))}/>
      {vectorSymbol(kind)}<span>{t(vectorLabels[kind])}{kind in CONTAINER_BOUNDARY_COLORS?<i className="legend-container-boundary" aria-hidden="true"
        data-container-boundary={kind} style={{borderColor:CONTAINER_BOUNDARY_COLORS[kind as keyof typeof CONTAINER_BOUNDARY_COLORS]}}/>:null}</span></label>)}</div></>:null,[onKindsChange,selectedKinds,t]);
  const stageFilters=useMemo(()=>onStagesChange?<>
    <div className="legend-filter-heading"><Button type="link" size="small" onClick={()=>onStagesChange([...mapVectorStages])}>{t('All')}</Button><Button type="link" size="small" onClick={()=>onStagesChange([])}>{t('None')}</Button></div>
    <div className="legend-stage-filters">{mapVectorStages.map(stage=>{const item=candidateStatusPresentation[stage];return <label className="legend-filter-row" key={stage}>
      <Checkbox aria-label={t('Show {stage}',{stage:t(item.label)})} checked={selectedStages.includes(stage)} onChange={event=>onStagesChange(toggle(selectedStages,stage,event.target.checked))}/>
      <span className="legend-symbol" style={{background:item.color}}>{item.glyph}</span><span>{t(item.label)}</span></label>;})}</div></>:null,[onStagesChange,selectedStages,t]);
  const scanKey=scanCoverage?<><div className="legend-scan-stages">{(['READY','PUBLISHING','WAITING_PUBLICATION','SCANNING','DOWNLOADING','QUEUED','PARTIAL','AWAITING_DATA'] as const).map(stage=>
    <span className="legend-row" key={stage}><ScanStatusSwatch stage={stage}/>{t(scanStages[stage].label)}</span>)}</div>
    <p>{scanCellSize&&scanCellSize!==512?t('{size} m summaries. Zoom in for 512 × 512 m cells.',{size:scanCellSize.toLocaleString(dateLocale)}):t('512 × 512 m scan cells.')}</p></>:null;
  const overlaySummary=controls?[controls.roadsEnabled&&t('OSM roads'),controls.trailsEnabled&&t('OSM trails'),controls.poisEnabled&&t('POIs'),controls.approachesEnabled&&t('Approach paths'),scanCoverage&&t('Scan coverage')].filter(Boolean).join(', '):'';
  return <details ref={details} open={controls?.open} className="rockdev-map-legend" aria-label={t('Map legend and controls')}
    onToggle={event=>{if(controls&&event.currentTarget.open!==controls.open)controls.onOpenChange(event.currentTarget.open);}}>
    <summary>{t('Map & layers')}</summary><div className="map-legend-content">
      {controls?<>
        {section('objects','Objects',objectFilters)}
        {section('stages','Stages',<>{stageFilters}{controls.archiveFilter}</>)}
        {section('characteristics','Characteristics',controls.characteristicFilters,controls.characteristicFilterCount?String(controls.characteristicFilterCount):undefined)}
        <section className="legend-control-section" aria-label={t('Basemap')}><Typography.Text strong>{t('Basemap')}</Typography.Text>{controls.view}</section>
        {section('underlays','Underlays',controls.rasters,rasters.map(layer=>t(layer.title)).join(', ')||t('None'))}
        {section('overlays','Overlays',<>
          <div className="map-tool-toggle"><Typography.Text>{t('OSM roads')}</Typography.Text><Switch aria-label={t("Show OSM roads")} checked={!!controls.roadsEnabled} disabled={!controls.roadsAvailable} onChange={visible=>controls.onRoadsEnabled?.(visible)}/></div>
          <div className="map-tool-toggle"><Typography.Text>{t('OSM trails')}</Typography.Text><Switch aria-label={t("Show OSM trails")} checked={controls.trailsEnabled} disabled={!controls.trailsAvailable} onChange={controls.onTrailsEnabled}/></div>
          <div className="map-tool-toggle"><Typography.Text>{t('OSM points of interest')}</Typography.Text><Switch aria-label={t('Show OSM points of interest')} checked={controls.poisEnabled} disabled={!controls.poisAvailable} onChange={controls.onPoisEnabled}/></div>
          {controls.onApproachesEnabled?<div className="map-tool-toggle"><Typography.Text>{t('Approach paths')}</Typography.Text><Switch aria-label={t('Show approach paths')} checked={!!controls.approachesEnabled} onChange={controls.onApproachesEnabled}/></div>:null}
          <div className="map-tool-toggle"><Typography.Text>{t('Scan coverage')}</Typography.Text><Switch aria-label={t('Show scan coverage')} checked={scanCoverage} onChange={controls.onCoverageVisible}/></div>
          {scanCoverage?<><Slider min={0} max={100} value={Math.round(controls.coverageOpacity*100)} ariaLabelForHandle={t('Scan coverage opacity')} onChange={value=>controls.onCoverageOpacity(value/100)}/>{scanKey}</>:null}
          <Typography.Text type="secondary">{t('Places and discovery candidates use the object, stage and characteristic filters.')}</Typography.Text>
          {controls.candidateMessage?<div role="status">{t(controls.candidateMessage)}<Button type="link" disabled={!controls.candidatesAvailable} aria-label={t('Refresh discovery candidates')} onClick={controls.onCandidatesRefresh}>{t('Refresh')}</Button></div>:null}
        </>,overlaySummary||t('None'))}
        {section('tools','Map tools',controls.tools,draftMarker||controls.editingActive?t('active'):undefined)}
      </>:<>
        {places||candidates?<section><Typography.Text strong>{t('Rock features')}</Typography.Text>
          <p>{t('Shape and main colour identify the object. The small badge shows its review or lifecycle stage.')}</p>
          {selectedKinds.map(kind=><span className="legend-row" key={kind}>{vectorSymbol(kind)}{t(vectorLabels[kind])}</span>)}
          {(candidates?Object.values(candidateStatusPresentation):Object.values(lifecyclePresentation)).map(item=><span className="legend-row" key={item.label}><span className="legend-symbol" style={{background:item.color}}>{item.glyph}</span>{t(item.label)}</span>)}
          <MapBehaviorKey/></section>:null}
        {rasters.map(layer=><section key={layer.id}><Typography.Text strong>{layer.title}</Typography.Text>{layer.legend.map(stop=><span key={stop.value}><i style={{background:stop.color}}/>{stop.value}{layer.units}</span>)}</section>)}
        {trails?<section>{Object.values(trailPresentation).map(item=><span className="legend-row" key={item.label}><span className="legend-line" style={{borderColor:item.color,borderTopStyle:item.dash[1]?'dashed':'solid'}}/>{t(item.label)}</span>)}</section>:null}
        {pois?<p>{t('Outdoor landmarks, parking, facilities, food and accommodation. More appear as you zoom in.')}</p>:null}{scanKey}
      </>}
      {selection?<div className="legend-row"><span className="legend-outline" style={{borderColor:'#facc15'}}/>{t('Selected priority cells')}</div>:null}
      {draftMarker?<div className="legend-row"><span className="legend-symbol" style={{background:'#f97316'}}>⌖</span>{t('Draft marker')}</div>:null}
    </div></details>;
}
