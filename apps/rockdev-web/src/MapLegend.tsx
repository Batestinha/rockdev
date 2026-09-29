import {useEffect,useRef,type ReactNode} from "react";
import {Button,Checkbox,Segmented,Slider,Switch,Typography} from "antd";
import type {DiscoveryCoverageMode,DiscoveryMapMarker,MapLayerDescriptor} from "@topomare/rockdev-contracts";
import {PlaceSymbol} from "./PlaceSymbol.js";
import {DiscoveryCandidateSymbol} from "./DiscoveryCandidateSymbol.js";
import {scanStages} from "./discovery-progress.js";
import {ScanStatusSwatch} from "./ScanStatusSwatch.js";
import {mapVectorKinds,mapVectorStages,type MapVectorKind,type MapVectorStage} from "./map-vector-filter.js";
import {candidateGroupPresentation,candidatePresentation,candidateStatusPresentation,lifecyclePresentation,trailPresentation} from "./presentation-registry.js";

export interface MapLegendControls {
  open:boolean;
  onOpenChange:(open:boolean)=>void;
  view:ReactNode;
  onPlacesVisible:(visible:boolean)=>void;
  candidatesAvailable:boolean;
  candidateMessage?:string;
  onCandidatesVisible:(visible:boolean)=>void;
  onCandidatesRefresh:()=>void;
  vectorKinds:readonly MapVectorKind[];
  vectorStages:readonly MapVectorStage[];
  onVectorKindsChange:(kinds:MapVectorKind[])=>void;
  onVectorStagesChange:(stages:MapVectorStage[])=>void;
  onCoverageVisible:(visible:boolean)=>void;
  coverageMode:DiscoveryCoverageMode;
  onCoverageMode:(mode:DiscoveryCoverageMode)=>void;
  coverageOpacity:number;
  onCoverageOpacity:(opacity:number)=>void;
  trailsEnabled:boolean;
  trailsAvailable:boolean;
  onTrailsEnabled:(visible:boolean)=>void;
  poisEnabled:boolean;
  poisAvailable:boolean;
  onPoisEnabled:(visible:boolean)=>void;
  zoom:number;
  rasters:ReactNode;
  tools:ReactNode;
  groupingDistances?:ReactNode;
}

const vectorLabels:Record<MapVectorKind,string>={
  BOULDER:"Boulder",LOW_CLIFF:"Short cliff",CLIFF_TO_APRON:"Rockfall area",
  SECTOR:"Sector",AREA:"Area",REGION:"Region",
};

function vectorSymbol(kind:MapVectorKind) {
  if(kind==="SECTOR"||kind==="AREA"||kind==="REGION")return <PlaceSymbol kind={kind} lifecycle="DEVELOPMENT_STARTED"/>;
  return <DiscoveryCandidateSymbol kind={kind}/>;
}

function toggleValue<T extends string>(values:readonly T[],value:T,checked:boolean):T[] {
  return checked?[...new Set([...values,value])]:values.filter(item=>item!==value);
}

export function MapLegend({trails=false,pois=false,scanCoverage=false,scanCellSize,candidates=false,candidateKind,places=false,rasters=[],draftMarker=false,navigation=false,selection=false,controls}:{
  trails?:boolean;pois?:boolean;scanCoverage?:boolean;scanCellSize?:number;candidates?:boolean;candidateKind?:DiscoveryMapMarker["candidateKind"];places?:boolean;
  rasters?:readonly MapLayerDescriptor[];draftMarker?:boolean;navigation?:boolean;selection?:boolean;controls?:MapLegendControls;
}) {
  const selectedKinds=controls?.vectorKinds??mapVectorKinds.filter(kind=>
    places||(candidates&&(kind==="BOULDER"||kind==="LOW_CLIFF"||kind==="CLIFF_TO_APRON")&&(!candidateKind||candidateKind===kind)));
  const selectedStages=controls?.vectorStages??mapVectorStages;
  const hasRockLayers=places||candidates||!!controls;
  const hasAnyLayer=trails||pois||scanCoverage||candidates||places||rasters.length>0||draftMarker||navigation||selection;
  const details=useRef<HTMLDetailsElement>(null);
  useEffect(()=>{if(controls&&details.current&&details.current.open!==controls.open)details.current.open=controls.open;},[controls?.open]);
  return <details ref={details} className="rockdev-map-legend" aria-label="Map legend and controls"
    onToggle={event=>{if(controls&&event.currentTarget.open!==controls.open)controls.onOpenChange(event.currentTarget.open);}}>
    <summary>Map &amp; layers</summary>
    <div className="map-legend-content">
      {controls?<section className="legend-control-section" aria-label="Map view controls">
        <Typography.Text strong>View</Typography.Text>{controls.view}
      </section>:null}

      {controls?<details className="legend-control-group" open><summary>Imagery &amp; geology</summary>{controls.rasters}</details>:
        rasters.map(layer=><section key={layer.id} aria-label={`${layer.title} key`}><Typography.Text strong>{layer.title}</Typography.Text>
          {layer.legend.length?<div className="raster-legend">{layer.legend.map(stop=><span key={stop.value}><i style={{background:stop.color}}/>{stop.value}{layer.units}</span>)}</div>:null}
          <p>{layer.kind==="GEOLOGY"?"Colours and symbols vary by sheet. Scale 1:50 000.":"Aerial imagery."}</p>
        </section>)}

      {hasRockLayers?<section aria-label="Rock feature and stage key">
        <Typography.Text strong>{controls?'Places & candidates':'Rock features'}</Typography.Text>
        {controls?<div className="legend-master-switches">
          <div className="map-tool-toggle"><Typography.Text>Development places</Typography.Text><Switch size="small" aria-label="Show development places" checked={places} onChange={controls.onPlacesVisible}/></div>
          <div className="map-tool-toggle"><Typography.Text>Scan candidates</Typography.Text><Switch size="small" aria-label="Show discovery candidates" checked={controls.candidatesAvailable&&candidates} disabled={!controls.candidatesAvailable} onChange={controls.onCandidatesVisible}/></div>
        </div>:null}
        {controls?<>
          <details className="legend-feature-filters"><summary>Object &amp; stage filters</summary>
          <p>Shape and main colour identify the object. The small badge shows its review or lifecycle stage.</p>
          <div className="legend-filter-heading"><Typography.Text className="legend-heading">Objects</Typography.Text><span><Button type="link" size="small" onClick={()=>controls.onVectorKindsChange([...mapVectorKinds])}>All</Button><Button type="link" size="small" onClick={()=>controls.onVectorKindsChange([])}>None</Button></span></div>
          <div className="legend-vector-filters">
            {mapVectorKinds.map(kind=><label className="legend-filter-row" key={kind}>
              <Checkbox aria-label={`Show ${vectorLabels[kind]} objects`} checked={selectedKinds.includes(kind)} onChange={event=>controls.onVectorKindsChange(toggleValue(selectedKinds,kind,event.target.checked))}/>
              {vectorSymbol(kind)}<span>{vectorLabels[kind]}</span>
            </label>)}
          </div>
          <div className="legend-filter-heading"><Typography.Text className="legend-heading">Stages</Typography.Text><span><Button type="link" size="small" onClick={()=>controls.onVectorStagesChange([...mapVectorStages])}>All</Button><Button type="link" size="small" onClick={()=>controls.onVectorStagesChange([])}>None</Button></span></div>
          <div className="legend-stage-filters">
            {mapVectorStages.map(stage=>{const item=candidateStatusPresentation[stage];return <label className="legend-filter-row" key={stage}>
              <Checkbox aria-label={`Show ${item.label}`} checked={selectedStages.includes(stage)} onChange={event=>controls.onVectorStagesChange(toggleValue(selectedStages,stage,event.target.checked))}/>
              <span className="legend-symbol" style={{background:item.color}}>{item.glyph}</span><span>{item.label}</span>
            </label>;})}
          </div>
          </details>
        </>:<>
          <p>Shape and main colour identify the object. The small badge shows its review or lifecycle stage.</p>
          {selectedKinds.map(kind=><span className="legend-row legend-discovery-row" key={kind}>{vectorSymbol(kind)}{vectorLabels[kind]}</span>)}
          <Typography.Text className="legend-heading">Stage badges</Typography.Text>
          {(candidates?Object.values(candidateStatusPresentation):Object.values(lifecyclePresentation)).map(item=><span className="legend-row" key={item.label}>
            <span className="legend-symbol" style={{background:item.color}}>{item.glyph}</span>{item.label}</span>)}
        </>}
        {controls?.candidateMessage?<div className="legend-layer-message" id="detector-layer-message" role="status">{controls.candidateMessage}<Button type="link" size="small" disabled={!controls.candidatesAvailable} aria-label="Refresh discovery candidates" onClick={controls.onCandidatesRefresh}>Refresh</Button></div>:null}
        {candidates?<details><summary>Candidate evidence groups</summary>
          {Object.values(candidateGroupPresentation).filter(group=>group.kinds.some(kind=>selectedKinds.includes(kind))).map(group=><div className="legend-candidate-group" role="group" aria-label={group.label} key={group.label}>
            <Typography.Text className="legend-heading">{group.label}</Typography.Text>
            {group.kinds.filter(kind=>selectedKinds.includes(kind)).map(kind=><span className="legend-row" key={kind}>{candidatePresentation[kind].label}</span>)}
            <Typography.Text type="secondary">{group.heightLabel}</Typography.Text>
          </div>)}
          <p>Numbered groups collect nearby candidates. A reviewed feature keeps its object icon and receives a lifecycle badge.</p>
        </details>:null}
        {places?<details aria-label="Development places key"><summary>Container marker behavior</summary>
          <p>S, A and R identify sectors, areas and regions. Their badge is derived from child lifecycles and shows Early or Advanced.</p>
          <p>Region → Area above zoom 12.60469; Area → Sector above 14.84809; Sector → Boulder above 16.85221. Tap a marker to inspect, or Explore children to zoom.</p>
          {controls?.groupingDistances}
        </details>:null}
      </section>:null}

      {trails||pois||controls?<section aria-label="OSM overlay controls">
        <Typography.Text strong>Paths &amp; points</Typography.Text>
        {controls?<>
          <div className="map-tool-toggle"><Typography.Text>OSM trails</Typography.Text><Switch size="small" aria-label="Show OSM trails" checked={controls.trailsEnabled} disabled={!controls.trailsAvailable} onChange={controls.onTrailsEnabled}/></div>
          {!controls.trailsAvailable?<Typography.Text type="secondary">Trail source unavailable.</Typography.Text>:controls.trailsEnabled&&controls.zoom<10?<Typography.Text type="secondary">Zoom in to see trails.</Typography.Text>:null}
          <div className="map-tool-toggle"><Typography.Text>OSM points of interest</Typography.Text><Switch size="small" aria-label="Show OSM points of interest" checked={controls.poisEnabled} disabled={!controls.poisAvailable} onChange={controls.onPoisEnabled}/></div>
          {!controls.poisAvailable?<Typography.Text type="secondary">Point source unavailable.</Typography.Text>:controls.poisEnabled&&controls.zoom<10?<Typography.Text type="secondary">Zoom in to see points.</Typography.Text>:null}
        </>:null}
        {trails?<details aria-label="OSM trails key"><summary>Trail styles</summary>
          {Object.values(trailPresentation).map(item=><span className="legend-row" key={item.label}><span className="legend-line" style={{borderColor:item.color,borderTopStyle:item.dash[1]?"dashed":"solid"}}/>{item.label}</span>)}
          <p>Red casing marks restricted access.</p></details>:null}
        {pois?<details aria-label="OSM points of interest key"><summary>Point styles</summary><p>Outdoor landmarks, parking, facilities, food and accommodation. More appear as you zoom in.</p></details>:null}
      </section>:null}

      {scanCoverage||controls?<section className="legend-scan-coverage" aria-label="Scan coverage key">
        <div className="map-tool-toggle"><Typography.Text strong>LiDAR scan coverage</Typography.Text>{controls?<Switch size="small" aria-label="Show scan coverage" checked={scanCoverage} onChange={controls.onCoverageVisible}/>:null}</div>
        {scanCoverage?<>
          {controls?<div className="legend-coverage-controls"><Segmented aria-label="Coverage source" value={controls.coverageMode} onChange={controls.onCoverageMode}
            options={[{value:"LIDAR",label:"LiDAR"}]}/>
            <label>Opacity <Slider min={0} max={100} value={Math.round(controls.coverageOpacity*100)} ariaLabelForHandle="Scan coverage opacity" onChange={value=>controls.onCoverageOpacity(value/100)}/></label>
          </div>:null}
          <div className="legend-scan-stages">{(["READY","PUBLISHING","WAITING_PUBLICATION","SCANNING","DOWNLOADING","QUEUED","PARTIAL","AWAITING_DATA"] as const).map(stage=><span className="legend-row" key={stage}>
            <ScanStatusSwatch stage={stage}/>{scanStages[stage].label}</span>)}</div>
          <details><summary>Other states &amp; grid</summary>
            {(["VALIDATING","PREPARING","SKIPPED","NO_COVERAGE"] as const).map(stage=><span className="legend-row" key={stage}><ScanStatusSwatch stage={stage}/>{scanStages[stage].label}</span>)}
            <p>{scanCellSize&&scanCellSize!==512?`${scanCellSize.toLocaleString()} m summaries. Zoom in for 512 × 512 m cells.`:"512 × 512 m scan cells."} LiDAR scan coverage.</p>
            <p>Red: attention. Amber: retrying. Yellow: selected. Paused or stale cells use lower opacity.</p>
          </details>
        </>:null}
      </section>:null}

      {controls?<details className="legend-control-group" open={draftMarker||navigation||undefined}><summary>Map tools{draftMarker||navigation?" · active":""}</summary>{controls.tools}</details>:null}
      {selection?<div className="legend-row"><span className="legend-outline" style={{borderColor:"#facc15"}}/>Selected priority cells</div>:null}
      {draftMarker?<div className="legend-row"><span className="legend-symbol" style={{background:"#f97316"}}>⌖</span>Draft marker</div>:null}
      {navigation?<div className="legend-row"><span className="legend-line" style={{borderColor:"#0f766e"}}/>Navigation route</div>:null}
      {!controls&&!hasAnyLayer?<p>No map layers are displayed.</p>:null}
    </div>
  </details>;
}
