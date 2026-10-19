import {Typography} from 'antd';
import {OUTDOOR_DIFFICULTIES,OUTDOOR_LANDSCAPES,OUTDOOR_NEUTRAL,OUTDOOR_VIA_FERRATA,OUTDOOR_VISIBILITY,type MapLayerDescriptor} from '@topomare/rockdev-contracts';
import {useEffect,useRef,type ReactNode} from 'react';
import {DiscoveryCandidateSymbol} from './DiscoveryCandidateSymbol.js';
import {MapBehaviorKey} from './MapBehaviorKey.js';
import {OfficialRouteSwatch} from './OfficialRoutesLegend.js';
import {PlaceSymbol} from './PlaceSymbol.js';
import {ScanStatusSwatch} from './ScanStatusSwatch.js';
import {scanStages} from './discovery-progress.js';
import {useLanguage} from './language.js';
import {mapVectorKindGroups,type MapVectorKind,type MapVectorStage} from './map-vector-filter.js';
import {candidateStatusPresentation,lifecyclePresentation,trailPresentation} from './presentation-registry.js';

/** What is drawn on the map right now; every flag means "visible at this zoom", not merely enabled. */
export interface MapKeyContent {
  places:boolean;candidates:boolean;kinds:readonly MapVectorKind[];stages:readonly MapVectorStage[];
  approaches:boolean;osmTrails:boolean;rockdevTrails:boolean;roads:boolean;viaFerratas:boolean;officialRoutes:boolean;
  outdoor:boolean;pois:boolean;rasters:readonly MapLayerDescriptor[];scanCoverage:boolean;scanCellSize?:number|undefined;
}
// SAC hiking scale, abridged from the Swiss Alpine Club definitions.
const sacDefinitions:Record<number,string>={
  1:'Well-trodden path, flat or gently sloped; little risk of falling.',
  2:'Continuous path, steep in places; some risk of falling. Sure-footedness helps.',
  3:'Exposed passages may need hands for balance; sure-footedness required.',
  4:'Path not always visible; hands needed in places; some exposure.',
  5:'Often pathless; easy climbing passages and real exposure.',
  6:'Mostly pathless; climbing up to grade II and very exposed.',
};
const kindSymbol=(kind:MapVectorKind)=>kind==='SECTOR'||kind==='AREA'||kind==='REGION'?<PlaceSymbol kind={kind} lifecycle="DEVELOPMENT_STARTED"/>:<DiscoveryCandidateSymbol kind={kind}/>;
const line=(color:string,dash?:string,width=3)=><svg width="34" height="12" viewBox="0 0 34 12" aria-hidden="true"><path d="M0 6H34" stroke={color} strokeWidth={width} {...(dash?{strokeDasharray:dash}:{})}/></svg>;

/** The map legend: read-only, and built only from what the map currently shows. */
export function MapKey({content,open,onOpenChange}:{content:MapKeyContent;open:boolean;onOpenChange:(open:boolean)=>void}){
  const {t,dateLocale}=useLanguage();
  const details=useRef<HTMLDetailsElement>(null);
  useEffect(()=>{if(details.current&&details.current.open!==open)details.current.open=open;},[open]);
  const section=(title:string,children:ReactNode)=><section className="map-key-section" aria-label={t(title)}><Typography.Text strong>{t(title)}</Typography.Text>{children}</section>;
  const row=(symbol:ReactNode,label:ReactNode,key?:string)=><span className="legend-row" key={key}>{symbol}<span>{label}</span></span>;
  const groups=mapVectorKindGroups.filter(group=>group.kinds.some(kind=>content.kinds.includes(kind)));
  const paths=content.approaches||content.osmTrails||content.rockdevTrails||content.roads||content.viaFerratas||content.officialRoutes;
  const graded=content.osmTrails||content.rockdevTrails;
  const sections=[
    (content.places||content.candidates)&&groups.length?section('Rockdev objects',<>
      <Typography.Paragraph type="secondary">{t('Shape and main colour identify the object. The small badge shows its review or lifecycle stage.')}</Typography.Paragraph>
      {groups.map(group=>row(kindSymbol(group.id),t(group.label),group.id))}
      {(content.candidates?Object.entries(candidateStatusPresentation).filter(([stage])=>content.stages.includes(stage as MapVectorStage)):Object.entries(lifecyclePresentation))
        .map(([key,item])=>row(<span className="legend-symbol" style={{background:item.color}}>{item.glyph}</span>,t(item.label),key))}
      <MapBehaviorKey/></>):null,
    paths?section('Paths & access',<>
      {content.approaches?<>{row(line('#2f855a',undefined,3),t('Approach path · Rockdev'))}{row(line('#f59e0b',undefined,5),t('Preferred approach'))}</>:null}
      {content.rockdevTrails?row(line(OUTDOOR_NEUTRAL,'5 3'),t('Rockdev trail · dashed, coloured by difficulty')):null}
      {content.osmTrails&&!content.outdoor?Object.values(trailPresentation).map(item=>row(line(item.color,item.dash[1]?'4 3':undefined),t(item.label),item.label)):null}
      {content.viaFerratas?row(line(OUTDOOR_VIA_FERRATA.color),t(OUTDOOR_VIA_FERRATA.label)):null}
      {content.officialRoutes?row(<OfficialRouteSwatch/>,t('Official routes · published by the responsible authority; coverage is incomplete')):null}
      {content.outdoor&&content.osmTrails?Object.entries(OUTDOOR_VISIBILITY).map(([name,dash])=>row(line(OUTDOOR_NEUTRAL,dash.join(' '),2),t('Trail visibility: {value}',{value:t(name)}),name)):null}
      {content.roads&&content.outdoor?<Typography.Paragraph type="secondary">{t('Width indicates road or path scale. The outer pattern shows track quality; the centre pattern shows trail visibility. Missing tags remain unknown.')}</Typography.Paragraph>:null}
    </>):null,
    graded?section('Difficulty (SAC hiking scale)',<>
      {OUTDOOR_DIFFICULTIES.map(item=>row(line(item.color),t(item.label),item.tag))}
      {row(line(OUTDOOR_NEUTRAL),t('Unrated path'))}
      <details className="map-key-definitions"><summary>{t('What each grade means')}</summary>
        <dl>{OUTDOOR_DIFFICULTIES.map(item=><div key={item.tag}><dt>{t(item.label)}</dt><dd>{t(sacDefinitions[item.grade]!)}</dd></div>)}</dl>
        <Typography.Paragraph type="secondary">{t('Grades describe mapped tags; they do not guarantee access or route suitability.')}</Typography.Paragraph>
      </details></>):null,
    content.outdoor?section('Landscape',<>
      {OUTDOOR_LANDSCAPES.map(landscape=>row(<svg width="34" height="26" viewBox="0 0 34 26" aria-hidden="true"><rect width="34" height="26" rx="3" fill={landscape.color}/>
        <path transform="translate(7 3)" d={landscape.path} fill="none" stroke={landscape.ink} strokeWidth="1.15" strokeLinecap="round" strokeLinejoin="round"/></svg>,t(landscape.label),landscape.id))}
      <Typography.Paragraph type="secondary">{t('Brown contours show elevations in metres.')}</Typography.Paragraph></>):null,
    content.pois?section('Points of interest',<Typography.Paragraph type="secondary">{t('Outdoor landmarks, parking, facilities, food and accommodation. More appear as you zoom in.')}</Typography.Paragraph>):null,
    ...content.rasters.filter(layer=>layer.legend.length).map(layer=>section(layer.title,<div className="map-key-ramp">
      {layer.legend.map(stop=>row(<i className="map-key-ramp-swatch" style={{background:stop.color}}/>,`${stop.value}${layer.units??''}`,String(stop.value)))}</div>)),
    content.scanCoverage?section('Scan coverage',<>
      {(['NOT_SCANNED','READY','PUBLISHING','WAITING_PUBLICATION','SCANNING','DOWNLOADING','QUEUED','PARTIAL','AWAITING_DATA'] as const).map(stage=>row(<ScanStatusSwatch stage={stage}/>,t(scanStages[stage].label),stage))}
      <Typography.Paragraph type="secondary">{content.scanCellSize&&content.scanCellSize!==512?t('{size} m summaries. Zoom in for 512 × 512 m cells.',{size:content.scanCellSize.toLocaleString(dateLocale)}):t('512 × 512 m scan cells.')}</Typography.Paragraph></>):null,
  ].filter(Boolean);
  return <details ref={details} className="rockdev-map-key" aria-label={t('Map legend')} open={open}
    onToggle={event=>{if(event.currentTarget.open!==open)onOpenChange(event.currentTarget.open);}}>
    <summary>{t('Legend')}</summary>
    <div className="map-key-content">{sections.length?sections:<Typography.Text type="secondary">{t('Nothing on the map needs a key here. Zoom in or turn on layers.')}</Typography.Text>}</div>
  </details>;
}
