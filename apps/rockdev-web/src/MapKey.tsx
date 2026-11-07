import {Switch,Typography} from 'antd';
import {OUTDOOR_DIFFICULTIES,OUTDOOR_LANDSCAPES,OUTDOOR_NEUTRAL,OUTDOOR_VIA_FERRATA,OUTDOOR_VISIBILITY,type MapLayerDescriptor,type DiscoverySources} from '@topomare/rockdev-contracts';
import {useEffect,useRef,type ReactNode} from 'react';
import {MapObjectRows} from './MapObjectKey.js';
import {CandidateEvidenceKey,ContainerBehaviorKey,SearchAreasKey} from './MapBehaviorKey.js';
import {OfficialRouteSwatch} from './OfficialRoutesLegend.js';
import {ScanStatusSwatch} from './ScanStatusSwatch.js';
import {scanStages} from './discovery-progress.js';
import {useLanguage} from './language.js';
import {defaultMapVectorStages,mapVectorSections,mapVectorStages,toggleMapVectorGroup,type MapVectorKind,type MapVectorStage} from './map-vector-filter.js';
import {candidateStatusPresentation,lifecyclePresentation,trailPresentation} from './presentation-registry.js';

import {LegendToggleRow,MapLegend as ExplorerLegend,type LegendToggle} from '@topomare/rockexplorer';
export interface MapKeyContent {
  sources?:DiscoverySources|undefined;places:boolean;candidates:boolean;kinds:readonly MapVectorKind[];stages:readonly MapVectorStage[];
  approaches:boolean;osmTrails:boolean;rockdevTrails:boolean;roads:boolean;viaFerratas:boolean;officialRoutes:boolean;
  outdoor:boolean;pois:boolean;rasters:readonly MapLayerDescriptor[];scanCoverage:boolean;scanCellSize?:number|undefined;
  onKinds?:((kinds:MapVectorKind[])=>void)|undefined;onStages?:((stages:MapVectorStage[])=>void)|undefined;
  trailsToggle?:LegendToggle|undefined;roadsToggle?:LegendToggle|undefined;parkingToggle?:LegendToggle|undefined;approachesToggle?:LegendToggle|undefined;
}
export function MapKey({content,open,onOpenChange}:{content:MapKeyContent;open:boolean;onOpenChange:(open:boolean)=>void}){
  const {t,dateLocale}=useLanguage();
  const kindToggle=(title:string):LegendToggle|undefined=>{const members=mapVectorSections.find(section=>section.title===title)?.kinds??[];
    return content.onKinds?{checked:members.some(kind=>content.kinds.includes(kind)),onChange:on=>content.onKinds!(toggleMapVectorGroup(content.kinds,members,on))}:undefined;};
  const stageRows=(content.candidates?Object.entries(candidateStatusPresentation):Object.entries(lifecyclePresentation)) as [MapVectorStage,{color:string;glyph:ReactNode;label:string}][];
  const stageRow=([stage,item]:[MapVectorStage,{color:string;glyph:ReactNode;label:string}])=>{const symbol=<span className="legend-symbol" style={{background:item.color}}>{item.glyph}</span>;
    return content.onStages&&(mapVectorStages as readonly string[]).includes(stage)?<LegendToggleRow key={stage} symbol={symbol} label={t(item.label)} checked={content.stages.includes(stage)}
      onChange={on=>content.onStages!(on?mapVectorStages.filter(value=>value===stage||content.stages.includes(value)):content.stages.filter(value=>value!==stage))}/>
      :<span className="legend-row" key={stage}>{symbol}<span>{t(item.label)}</span></span>;};
  return <ExplorerLegend open={open} onOpenChange={onOpenChange} content={{...content,
    groups:[
      ...(content.places?[{key:'development',title:'Places in development',toggle:kindToggle('Places in development'),body:<><MapObjectRows title="Places in development" sources={content.sources} kinds={content.kinds} onKinds={content.onKinds} parkingToggle={content.parkingToggle} approachesToggle={content.approachesToggle}/><ContainerBehaviorKey/></>}]:[]),
      ...(content.candidates?[{key:'opportunities',title:'Opportunities',toggle:kindToggle('Opportunities'),body:<><MapObjectRows title="Opportunities" sources={content.sources} kinds={content.kinds} onKinds={content.onKinds}/>
        <Typography.Paragraph type="secondary">{t('Magnifying glasses mark opportunities. Nearby opportunities share a numbered cluster; zoom in to see individual markers.')}</Typography.Paragraph>
        <CandidateEvidenceKey/><SearchAreasKey/></>}]:[]),
      ...(content.places||content.candidates?[{key:'lifecycle',title:'Lifecycle stages',toggle:content.onStages?{checked:content.stages.length>0,onChange:(on:boolean)=>content.onStages!(on?[...defaultMapVectorStages]:[])}:undefined,body:<>
        <Typography.Paragraph type="secondary">{t('The picture and ring colour identify the object. The small badge shows its review or lifecycle stage.')}</Typography.Paragraph>
        {stageRows.map(stageRow)}</>}]:[]),
    ],
    lateGroups:content.scanCoverage?[{key:'scan',title:'Scan coverage',body:<>
      {(['NOT_SCANNED','READY','PUBLISHING','WAITING_PUBLICATION','SCANNING','DOWNLOADING','QUEUED','PARTIAL','AWAITING_DATA'] as const).map(stage=><span className="legend-row" key={stage}><ScanStatusSwatch stage={stage}/>{t(scanStages[stage].label)}</span>)}
      <Typography.Paragraph type="secondary">{content.scanCellSize&&content.scanCellSize!==512?t('{size} m summaries. Zoom in for 512 × 512 m cells.',{size:content.scanCellSize.toLocaleString(dateLocale)}):t('512 × 512 m scan cells.')}</Typography.Paragraph></>}]:[]}}/>;
}
