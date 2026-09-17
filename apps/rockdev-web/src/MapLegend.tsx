import {Typography} from 'antd';
import type {DiscoveryMapMarker,MapLayerDescriptor} from '@topomare/rockdev-contracts';
import {DiscoveryCandidateSymbol} from './DiscoveryCandidateSymbol.js';
import {scanStages} from './discovery-progress.js';
import {ScanStatusSwatch} from './ScanStatusSwatch.js';
import {candidateGroupPresentation,candidatePresentation,candidateStatusPresentation,lifecyclePresentation,placeKindPresentation} from './presentation-registry.js';

export function MapLegend({scanCoverage=false,scanCellSize,candidates=false,candidateKind,places=false,rasters=[],draftMarker=false,navigation=false,selection=false}:{
  scanCoverage?:boolean;scanCellSize?:number;candidates?:boolean;candidateKind?:DiscoveryMapMarker['candidateKind'];places?:boolean;
  rasters?:readonly MapLayerDescriptor[];draftMarker?:boolean;navigation?:boolean;selection?:boolean;
}) {
  return <details className="rockdev-map-legend" aria-label="Visible map layers legend">
    <summary>Map legend</summary>
    <div className="map-legend-content">
      {scanCoverage?<section className="legend-scan-coverage" aria-label="Scan coverage key">
        <Typography.Text strong>Scan coverage</Typography.Text>
        <div className="legend-scan-stages">{(['READY','PUBLISHING','WAITING_PUBLICATION','SCANNING','DOWNLOADING','QUEUED','PARTIAL','AWAITING_DATA'] as const).map(stage=><span className="legend-row" key={stage}>
          <ScanStatusSwatch stage={stage}/>{scanStages[stage].label}</span>)}</div>
        <details><summary>Other scan states & grid</summary>
          {(['VALIDATING','PREPARING','SKIPPED','NO_COVERAGE'] as const).map(stage=><span className="legend-row" key={stage}><ScanStatusSwatch stage={stage}/>{scanStages[stage].label}</span>)}
          <p>{scanCellSize&&scanCellSize!==512?`${scanCellSize.toLocaleString()} m summaries. Zoom in for 512 × 512 m cells.`:'512 × 512 m scan cells.'} Source data may have gaps. LiDAR and imagery scan separately.</p>
          <p>Red outline: needs attention. Paused or stale results retain their status colours.</p>
        </details>
      </section>:null}
      {candidates?<section aria-label="Boulder discovery key"><Typography.Text strong>Boulder discovery</Typography.Text>
        {Object.values(candidateGroupPresentation).filter(group=>!candidateKind||group.kinds.some(kind=>kind===candidateKind)).map(group=><div className="legend-candidate-group" role="group" aria-label={group.label} key={group.label}>
          <Typography.Text className="legend-heading">{group.label}</Typography.Text>
          {group.kinds.filter(kind=>!candidateKind||kind===candidateKind).map(kind=><span className="legend-row legend-discovery-row" key={kind}><DiscoveryCandidateSymbol kind={kind}/>{candidatePresentation[kind].label}</span>)}
          <Typography.Text type="secondary">{group.heightLabel}</Typography.Text>
        </div>)}
        <details><summary>Review badges & groups</summary>
          {[candidateStatusPresentation.UNREVIEWED].map(item=><span className="legend-row" key={item.label}><span className="legend-symbol" style={{background:item.color}}>{item.glyph}</span>{item.label}</span>)}
          <p>Numbered groups collect nearby candidates. Reviewed candidates appear in Development places with the shared place stage.</p>
        </details>
      </section>:null}
      {places?<details aria-label="Development places key"><summary>Development places</summary>
        {Object.values(lifecyclePresentation).map(item=><span className="legend-row" key={item.label}><span className="legend-symbol" style={{background:item.color}}>{item.glyph}</span>{item.label}</span>)}
        <p>Place kind badge: {Object.values(placeKindPresentation).map(item=>`${item.badge} ${item.label}`).join(' · ')}</p>
      </details>:null}
      {rasters.map(layer=><section key={layer.id} aria-label={`${layer.title} key`}><Typography.Text strong>{layer.title}</Typography.Text>
        {layer.legend.length?<div className="raster-legend">{layer.legend.map(stop=><span key={stop.value}><i style={{background:stop.color}}/>{stop.value}{layer.units}</span>)}</div>:null}
        {layer.kind==='GEOLOGY'?<p>Colours and symbols vary by sheet. Inspect the map for its sheet legend. Scale 1:50 000.</p>:
          layer.id==='openstreetmap'?<p>Streets, paths, settlements and points of interest.</p>:<p>Aerial imagery{layer.id==='discovery-imagery'?' used by discovery. Transparent areas have no published image.':'.'}</p>}
        {layer.provider?<a href={layer.id==='openstreetmap'?'https://www.openstreetmap.org/key':layer.provider.url} target="_blank" rel="noreferrer">{layer.kind==='GEOLOGY'?'Sheet legends & notes':layer.id==='openstreetmap'?'OpenStreetMap key':'Image source'}</a>:null}
      </section>)}
      {selection?<div className="legend-row"><span className="legend-outline" style={{borderColor:'#facc15'}}/>Selected priority cells</div>:null}
      {draftMarker?<div className="legend-row"><span className="legend-symbol" style={{background:'#f97316'}}>⌖</span>Draft marker</div>:null}
      {navigation?<div className="legend-row"><span className="legend-line" style={{borderColor:'#0f766e'}}/>Navigation route</div>:null}
      {!scanCoverage&&!candidates&&!places&&!rasters.length&&!draftMarker&&!navigation&&!selection?<p>No map layers are displayed.</p>:null}
    </div>
  </details>;
}
