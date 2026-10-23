import {Typography} from 'antd';
import {OUTDOOR_DIFFICULTIES,OUTDOOR_LANDSCAPES,OUTDOOR_NEUTRAL,OUTDOOR_VIA_FERRATA,OUTDOOR_VISIBILITY,type MapLayerDescriptor,type DiscoverySources} from '@topomare/rockdev-contracts';
import {useEffect,useRef,type ReactNode} from 'react';
import {MapObjectKey} from './MapObjectKey.js';
import {MapBehaviorKey} from './MapBehaviorKey.js';
import {OfficialRouteSwatch} from './OfficialRoutesLegend.js';
import {ScanStatusSwatch} from './ScanStatusSwatch.js';
import {scanStages} from './discovery-progress.js';
import {useLanguage} from './language.js';
import {mapVectorKindGroups,type MapVectorKind,type MapVectorStage} from './map-vector-filter.js';
import {candidateStatusPresentation,lifecyclePresentation,trailPresentation} from './presentation-registry.js';

import {MapLegend as ExplorerLegend} from '@topomare/rockexplorer';
export interface MapKeyContent {
  sources?:DiscoverySources|undefined;places:boolean;candidates:boolean;kinds:readonly MapVectorKind[];stages:readonly MapVectorStage[];
  approaches:boolean;osmTrails:boolean;rockdevTrails:boolean;roads:boolean;viaFerratas:boolean;officialRoutes:boolean;
  outdoor:boolean;pois:boolean;rasters:readonly MapLayerDescriptor[];scanCoverage:boolean;scanCellSize?:number|undefined;
}
export function MapKey({content,open,onOpenChange}:{content:MapKeyContent;open:boolean;onOpenChange:(open:boolean)=>void}){
  const {t,dateLocale}=useLanguage();
  return <ExplorerLegend open={open} onOpenChange={onOpenChange} content={{...content,
    objects:(content.places||content.candidates)?<>
      <Typography.Paragraph type="secondary">{t('The picture and ring colour identify the object. The small badge shows its review or lifecycle stage.')}</Typography.Paragraph>
      <MapObjectKey sources={content.sources} kinds={content.kinds} places={content.places} candidates={content.candidates}/>
      {(content.candidates?Object.entries(candidateStatusPresentation).filter(([stage])=>content.stages.includes(stage as MapVectorStage)):Object.entries(lifecyclePresentation)).map(([key,item])=><span className="legend-row" key={key}><span className="legend-symbol" style={{background:item.color}}>{item.glyph}</span><span>{t(item.label)}</span></span>)}
      <MapBehaviorKey/></>:null,
    extensions:content.scanCoverage?<section className="map-key-section" aria-label={t('Scan coverage')}><Typography.Text strong>{t('Scan coverage')}</Typography.Text>
      {(['NOT_SCANNED','READY','PUBLISHING','WAITING_PUBLICATION','SCANNING','DOWNLOADING','QUEUED','PARTIAL','AWAITING_DATA'] as const).map(stage=><span className="legend-row" key={stage}><ScanStatusSwatch stage={stage}/>{t(scanStages[stage].label)}</span>)}
      <Typography.Paragraph type="secondary">{content.scanCellSize&&content.scanCellSize!==512?t('{size} m summaries. Zoom in for 512 × 512 m cells.',{size:content.scanCellSize.toLocaleString(dateLocale)}):t('512 × 512 m scan cells.')}</Typography.Paragraph>
    </section>:null}}/>;
}
