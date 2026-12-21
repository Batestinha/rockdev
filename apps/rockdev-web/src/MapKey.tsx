import { BodyParagraph, Switch } from "@topomare/ui";

import {type MapLayerDescriptor,type DiscoverySources} from '@topomare/rockdev-contracts';
import type {ReactNode} from 'react';
import {MapObjectRows} from './MapObjectKey.js';
import {ContainerBehaviorKey} from './MapBehaviorKey.js';
import {ScanStatusSwatch} from './ScanStatusSwatch.js';
import {scanLegendStages} from './discovery-progress.js';
import {defaultMapVectorStages,mapVectorKindGroups,mapVectorSections,mapVectorStages,toggleMapVectorGroup,type MapVectorKind,type MapVectorStage} from './map-vector-filter.js';
import {lifecyclePresentation} from './presentation-registry.js';
import type {ContainerBoundaryColors} from '@topomare/rockdev-contracts';

import {LegendHelp,SEARCH_AREA_LEGEND_HELP,OPPORTUNITY_LEGEND_HELP,BUSTED_LEGEND_HELP,useExplorerLanguage,DiscoveryGroupSymbol,PlaceArtworkSymbol,explorerLegendContent,MapLegend as ExplorerLegend,type LegendPlaceKind,type LegendToggle} from '@topomare/rockexplorer';
export interface MapKeyContent {
  sources?:DiscoverySources|undefined;places:boolean;candidates:boolean;kinds:readonly MapVectorKind[];stages:readonly MapVectorStage[];
  approaches:boolean;osmTrails:boolean;rockdevTrails:boolean;roads:boolean;viaFerratas:boolean;officialRoutes:boolean;
  outdoor:boolean;pois:boolean;rasters:readonly MapLayerDescriptor[];scanCoverage:boolean;scanCellSize?:number|undefined;
  containerColors?:ContainerBoundaryColors|undefined;
  bustedSearchAreas?:LegendToggle|undefined;bustedOpportunities?:LegendToggle|undefined;
  onKinds?:((kinds:MapVectorKind[])=>void)|undefined;onStages?:((stages:MapVectorStage[])=>void)|undefined;
  trailsToggle?:LegendToggle|undefined;roadsToggle?:LegendToggle|undefined;parkingToggle?:LegendToggle|undefined;approachesToggle?:LegendToggle|undefined;
}
const PLACES_SECTION='Places in development',SEARCH_AREAS_SECTION='Search areas',OPPORTUNITIES_SECTION='Opportunities';
/** The map legend: the shared places, lifecycle and path sections, with Rockdev's opportunities and scan coverage added through the shared builder. */
export function MapKey({content,open,onOpenChange}:{content:MapKeyContent;open:boolean;onOpenChange:(open:boolean)=>void}){
  const {t,dateLocale}=useExplorerLanguage();
  const sectionToggle=(title:string):LegendToggle|undefined=>{const members=mapVectorSections.find(section=>section.title===title)?.kinds??[];
    return content.onKinds?{checked:members.some(kind=>content.kinds.includes(kind)),onChange:on=>content.onKinds!(toggleMapVectorGroup(content.kinds,members,on))}:undefined;};
  const kindToggle=(kind:LegendPlaceKind):LegendToggle|undefined=>{const group=mapVectorKindGroups.find(item=>item.id===kind);
    return content.onKinds&&group?{checked:group.kinds.some(member=>content.kinds.includes(member)),onChange:on=>content.onKinds!(toggleMapVectorGroup(content.kinds,group.kinds,on))}:undefined;};
  const placeKinds=(mapVectorSections.find(section=>section.title===PLACES_SECTION)?.kinds??[]).filter((kind):kind is LegendPlaceKind=>kind==='BOULDER'||kind==='CLIFF'||kind==='CLIMBING_FACILITY'||kind==='SECTOR'||kind==='AREA'||kind==='REGION');
  const stages=Object.entries(lifecyclePresentation).filter(([key])=>key!=='ARCHIVED').map(([key,item])=>({key,label:item.label,color:item.color,glyph:item.glyph as ReactNode}));
  const stageToggle=(stage:string):LegendToggle|undefined=>content.onStages&&(mapVectorStages as readonly string[]).includes(stage)?{checked:content.stages.includes(stage as MapVectorStage),
    onChange:on=>content.onStages!(on?mapVectorStages.filter(value=>value===stage||content.stages.includes(value)):content.stages.filter(value=>value!==stage))}:undefined;
  return <ExplorerLegend open={open} onOpenChange={onOpenChange} content={explorerLegendContent({...content,
    places:content.places?{kinds:placeKinds,toggle:sectionToggle(PLACES_SECTION),kindToggle,containerColors:content.containerColors,
      parking:content.parkingToggle??true,approaches:content.approachesToggle??true,footer:<ContainerBehaviorKey/>}:false,
    // Search areas and opportunities are separate families (user, 2026-11-12): a magnifying glass for what someone
    // chose to search, an amber outline for what a machine or map source suggests. They also group apart (2026-11-13).
    groups:content.candidates?[{key:'search-areas',title:SEARCH_AREAS_SECTION,help:SEARCH_AREA_LEGEND_HELP,toggle:sectionToggle(SEARCH_AREAS_SECTION),body:<><MapObjectRows title={SEARCH_AREAS_SECTION} sources={content.sources} kinds={content.kinds} onKinds={content.onKinds}/>
      <span className="legend-row"><DiscoveryGroupSymbol family="SEARCH_AREA"/><span>{t('Nearby search areas')}</span><LegendHelp label={t('Nearby search areas')}>{t('Nearby search areas share a count and group separately from opportunities. Zoom in to see individual markers.')}</LegendHelp></span>
      {content.bustedSearchAreas?<div className="map-tool-toggle"><span className="legend-row"><span style={{display:'flex'}}><PlaceArtworkSymbol artwork="BOULDER_SEARCH_AREA" busted size={32}/><PlaceArtworkSymbol artwork="CLIFF_SEARCH_AREA" busted size={32}/></span><span>{t('Busted search areas')}</span><LegendHelp label={t('Busted search areas')}>{t(BUSTED_LEGEND_HELP)}</LegendHelp></span><Switch size="small" aria-label={t('Show busted search areas')} {...content.bustedSearchAreas} /></div>:null}</>},
      {key:'opportunities',title:OPPORTUNITIES_SECTION,help:OPPORTUNITY_LEGEND_HELP,toggle:sectionToggle(OPPORTUNITIES_SECTION),body:<><MapObjectRows title={OPPORTUNITIES_SECTION} sources={content.sources} kinds={content.kinds} onKinds={content.onKinds}/>
      <span className="legend-row"><DiscoveryGroupSymbol family="OPPORTUNITY"/><span>{t('Nearby opportunities')}</span><LegendHelp label={t('Nearby opportunities')}>{t('Nearby opportunities share an amber count with a ? badge. Zoom in to see individual markers.')}</LegendHelp></span>
      {content.bustedOpportunities?<div className="map-tool-toggle"><span className="legend-row"><span style={{display:'flex'}}><PlaceArtworkSymbol artwork="MACHINE_BOULDER" busted size={32}/><PlaceArtworkSymbol artwork="MACHINE_CLIFF" busted size={32}/></span><span>{t('Busted opportunities')}</span><LegendHelp label={t('Busted opportunities')}>{t(BUSTED_LEGEND_HELP)}</LegendHelp></span><Switch size="small" aria-label={t('Show busted opportunities')} {...content.bustedOpportunities} /></div>:null}</>}]:[],
    lifecycle:content.places||content.candidates?{stages,stageToggle,toggle:content.onStages?{checked:content.stages.length>0,onChange:(on:boolean)=>content.onStages!(on?[...defaultMapVectorStages]:[])}:undefined}:false,
    lateGroups:content.scanCoverage?[{key:'scan',title:'Scan coverage',body:<>
      {(['NOT_SCANNED','READY','PUBLISHING','WAITING_PUBLICATION','SCANNING','DOWNLOADING','QUEUED','PARTIAL','AWAITING_DATA'] as const).map(stage=><span className="legend-row" key={stage}><ScanStatusSwatch stage={stage}/><span>{t(scanLegendStages[stage].label)}</span><LegendHelp label={t(scanLegendStages[stage].label)}>{t(scanLegendStages[stage].help)}</LegendHelp></span>)}
      <BodyParagraph type="secondary">{content.scanCellSize&&content.scanCellSize!==512?t('{size} m summaries. Zoom in for 512 × 512 m cells.',{size:content.scanCellSize.toLocaleString(dateLocale)}):t('512 × 512 m scan cells.')}</BodyParagraph></>}]:[]})}/>;
}
