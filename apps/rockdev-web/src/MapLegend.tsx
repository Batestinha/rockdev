import {useEffect,useMemo,useRef,type ReactNode} from "react";
import {Button,Checkbox,Segmented,Slider,Switch,Typography} from "antd";
import type {DiscoveryCoverageMode,DiscoveryMapMarker,MapLayerDescriptor} from "@topomare/rockdev-contracts";
import {PlaceSymbol} from "./PlaceSymbol.js";
import {DiscoveryCandidateSymbol} from "./DiscoveryCandidateSymbol.js";
import {scanStages} from "./discovery-progress.js";
import {ScanStatusSwatch} from "./ScanStatusSwatch.js";
import {mapVectorKinds,mapVectorStages,type MapVectorKind,type MapVectorStage} from "./map-vector-filter.js";
import {candidateGroupPresentation,candidatePresentation,candidateStatusPresentation,lifecyclePresentation,trailPresentation} from "./presentation-registry.js";
import {useLanguage} from "./language.js";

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
  archiveFilter?:ReactNode;
  characteristicFilters?:ReactNode;
  characteristicFilterCount?:number;
  onCoverageVisible:(visible:boolean)=>void;
  coverageMode:DiscoveryCoverageMode;
  onCoverageMode:(mode:DiscoveryCoverageMode)=>void;
  coverageOpacity:number;
  onCoverageOpacity:(opacity:number)=>void;
  roadsEnabled?:boolean;
  roadsAvailable?:boolean;
  onRoadsEnabled?:(visible:boolean)=>void;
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

export function MapLegend({trails=false,pois=false,scanCoverage=false,scanCellSize,candidates=false,candidateKind,places=false,rasters=[],draftMarker=false,selection=false,controls}:{
  trails?:boolean;pois?:boolean;scanCoverage?:boolean;scanCellSize?:number;candidates?:boolean;candidateKind?:DiscoveryMapMarker["candidateKind"];places?:boolean;
  rasters?:readonly MapLayerDescriptor[];draftMarker?:boolean;selection?:boolean;controls?:MapLegendControls;
}) {
  const {t,dateLocale}=useLanguage();
  const selectedKinds=controls?.vectorKinds??mapVectorKinds.filter(kind=>
    places||(candidates&&(kind==="BOULDER"||kind==="LOW_CLIFF"||kind==="CLIFF_TO_APRON")&&(!candidateKind||candidateKind===kind)));
  const selectedStages=controls?.vectorStages??mapVectorStages;
  const onKindsChange=controls?.onVectorKindsChange,onStagesChange=controls?.onVectorStagesChange;
  // Camera publications refresh imagery, not the object/stage filter tree.
  // Reuse these subtrees only while every value and callback stays identical.
  const objectFilters=useMemo(()=>onKindsChange?<>
    <div className="legend-filter-heading"><Typography.Text className="legend-heading">{t("Objects")}</Typography.Text><span><Button type="link" size="small" onClick={()=>onKindsChange([...mapVectorKinds])}>{t("All")}</Button><Button type="link" size="small" onClick={()=>onKindsChange([])}>{t("None")}</Button></span></div>
    <div className="legend-vector-filters">
      {mapVectorKinds.map(kind=><label className="legend-filter-row" key={kind}>
        <Checkbox aria-label={t("Show {kind} objects",{kind:t(vectorLabels[kind])})} checked={selectedKinds.includes(kind)} onChange={event=>onKindsChange(toggleValue(selectedKinds,kind,event.target.checked))}/>
        {vectorSymbol(kind)}<span>{t(vectorLabels[kind])}</span>
      </label>)}
    </div>
  </>:null,[onKindsChange,selectedKinds,t]);
  const stageHeading=useMemo(()=>onStagesChange?<div className="legend-filter-heading"><Typography.Text className="legend-heading">{t("Stages")}</Typography.Text><span><Button type="link" size="small" onClick={()=>onStagesChange([...mapVectorStages])}>{t("All")}</Button><Button type="link" size="small" onClick={()=>onStagesChange([])}>{t("None")}</Button></span></div>:null,[onStagesChange,t]);
  const stageFilters=useMemo(()=>onStagesChange?mapVectorStages.map(stage=>{const item=candidateStatusPresentation[stage];return <label className="legend-filter-row" key={stage}>
    <Checkbox aria-label={t("Show {stage}",{stage:t(item.label)})} checked={selectedStages.includes(stage)} onChange={event=>onStagesChange(toggleValue(selectedStages,stage,event.target.checked))}/>
    <span className="legend-symbol" style={{background:item.color}}>{item.glyph}</span><span>{t(item.label)}</span>
  </label>;}):null,[onStagesChange,selectedStages,t]);
  const hasRockLayers=places||candidates||!!controls;
  const hasAnyLayer=trails||pois||scanCoverage||candidates||places||rasters.length>0||draftMarker||selection;
  const details=useRef<HTMLDetailsElement>(null);
  useEffect(()=>{if(controls&&details.current&&details.current.open!==controls.open)details.current.open=controls.open;},[controls?.open]);
  return <details ref={details} className="rockdev-map-legend" aria-label={t("Map legend and controls")}
    onToggle={event=>{if(controls&&event.currentTarget.open!==controls.open)controls.onOpenChange(event.currentTarget.open);}}>
    <summary>{t("Map & layers")}</summary>
    <div className="map-legend-content">
      {controls?<section className="legend-control-section" aria-label={t("Map view controls")}>
        <Typography.Text strong>{t("View")}</Typography.Text>{controls.view}
      </section>:null}

      {controls?<details className="legend-control-group" open><summary>{t("Imagery & geology")}</summary>{controls.rasters}</details>:
        rasters.map(layer=><section key={layer.id} aria-label={t("{value1} key", {value1: layer.title})}><Typography.Text strong>{layer.title}</Typography.Text>
          {layer.legend.length?<div className="raster-legend">{layer.legend.map(stop=><span key={stop.value}><i style={{background:stop.color}}/>{stop.value}{layer.units}</span>)}</div>:null}
          <p>{t(layer.kind==="GEOLOGY"?"Colours and symbols vary by sheet. Scale 1:50 000.":"Aerial imagery.")}</p>
        </section>)}

      {hasRockLayers?<section aria-label={t("Rock feature and stage key")}>
        <Typography.Text strong>{t(controls?'Places & candidates':'Rock features')}</Typography.Text>
        {controls?<div className="legend-master-switches">
          <div className="map-tool-toggle"><Typography.Text>{t("Development places")}</Typography.Text><Switch size="small" aria-label={t("Show development places")} checked={places} onChange={controls.onPlacesVisible}/></div>
          <div className="map-tool-toggle"><Typography.Text>{t("Scan candidates")}</Typography.Text><Switch size="small" aria-label={t("Show discovery candidates")} checked={controls.candidatesAvailable&&candidates} disabled={!controls.candidatesAvailable} onChange={controls.onCandidatesVisible}/></div>
        </div>:null}
        {controls?<>
          <details className="legend-feature-filters"><summary>{t("Object & stage filters")}</summary>
          <p>{t("Shape and main colour identify the object. The small badge shows its review or lifecycle stage.")}</p>
          {objectFilters}
          {stageHeading}
          <div className="legend-stage-filters">
            {stageFilters}
            {controls.archiveFilter}
          </div>
          {controls.characteristicFilters?<details className="legend-characteristic-filters"><summary>{t("Characteristics")}{controls.characteristicFilterCount?` (${controls.characteristicFilterCount})`:''}</summary>
            {controls.characteristicFilters}
          </details>:null}
          </details>
        </>:<>
          <p>{t("Shape and main colour identify the object. The small badge shows its review or lifecycle stage.")}</p>
          {selectedKinds.map(kind=><span className="legend-row legend-discovery-row" key={kind}>{vectorSymbol(kind)}{t(vectorLabels[kind])}</span>)}
          <Typography.Text className="legend-heading">{t("Stage badges")}</Typography.Text>
          {(candidates?Object.values(candidateStatusPresentation):Object.values(lifecyclePresentation)).map(item=><span className="legend-row" key={item.label}>
            <span className="legend-symbol" style={{background:item.color}}>{item.glyph}</span>{t(item.label)}</span>)}
        </>}
        {controls?.candidateMessage?<div className="legend-layer-message" id="detector-layer-message" role="status">{t(controls.candidateMessage)}<Button type="link" size="small" disabled={!controls.candidatesAvailable} aria-label={t("Refresh discovery candidates")} onClick={controls.onCandidatesRefresh}>{t("Refresh")}</Button></div>:null}
        {candidates?<details><summary>{t("Candidate evidence groups")}</summary>
          {Object.values(candidateGroupPresentation).filter(group=>group.kinds.some(kind=>selectedKinds.includes(kind))).map(group=><div className="legend-candidate-group" role="group" aria-label={t(group.label)} key={group.label}>
            <Typography.Text className="legend-heading">{t(group.label)}</Typography.Text>
            {group.kinds.filter(kind=>selectedKinds.includes(kind)).map(kind=><span className="legend-row" key={kind}>{t(candidatePresentation[kind].label)}</span>)}
            <Typography.Text type="secondary">{t(group.heightLabel)}</Typography.Text>
          </div>)}
          <p>{t("Numbered groups collect nearby candidates. A reviewed feature keeps its object icon and receives a lifecycle badge.")}</p>
        </details>:null}
        {places?<details aria-label={t("Development places key")}><summary>{t("Container marker behavior")}</summary>
          <p>{t("S, A and R identify sectors, areas and regions. Their badge is derived from child lifecycles and shows Early or Advanced.")}</p>
          <p>{t("Region → Area above zoom 12.60469; Area → Sector above 14.84809; Sector → Boulder above 16.85221. Click a container to explore its children.")}</p>
          {controls?.groupingDistances}
        </details>:null}
      </section>:null}

      {trails||pois||controls?<section aria-label={t("OSM overlay controls")}>
        <Typography.Text strong>{t("Paths & points")}</Typography.Text>
        {controls?<>
          <div className="map-tool-toggle"><Typography.Text>{t("OSM roads")}</Typography.Text><Switch size="small" aria-label={t("Show OSM roads")} checked={controls.roadsEnabled??false} disabled={!controls.roadsAvailable} onChange={visible=>controls.onRoadsEnabled?.(visible)}/></div>
          {!controls.roadsAvailable?<Typography.Text type="secondary">{t("Road source unavailable.")}</Typography.Text>:controls.roadsEnabled&&controls.zoom<6?<Typography.Text type="secondary">{t("Zoom in to see roads.")}</Typography.Text>:null}
          <div className="map-tool-toggle"><Typography.Text>{t("OSM trails")}</Typography.Text><Switch size="small" aria-label={t("Show OSM trails")} checked={controls.trailsEnabled} disabled={!controls.trailsAvailable} onChange={controls.onTrailsEnabled}/></div>
          {!controls.trailsAvailable?<Typography.Text type="secondary">{t("Trail source unavailable.")}</Typography.Text>:controls.trailsEnabled&&controls.zoom<10?<Typography.Text type="secondary">{t("Zoom in to see trails.")}</Typography.Text>:null}
          <div className="map-tool-toggle"><Typography.Text>{t("OSM points of interest")}</Typography.Text><Switch size="small" aria-label={t("Show OSM points of interest")} checked={controls.poisEnabled} disabled={!controls.poisAvailable} onChange={controls.onPoisEnabled}/></div>
          {!controls.poisAvailable?<Typography.Text type="secondary">{t("Point source unavailable.")}</Typography.Text>:controls.poisEnabled&&controls.zoom<10?<Typography.Text type="secondary">{t("Zoom in to see points.")}</Typography.Text>:null}
        </>:null}
        {trails?<details aria-label={t("OSM trails key")}><summary>{t("Trail styles")}</summary>
          {Object.values(trailPresentation).map(item=><span className="legend-row" key={item.label}><span className="legend-line" style={{borderColor:item.color,borderTopStyle:item.dash[1]?"dashed":"solid"}}/>{t(item.label)}</span>)}
          <p>{t("Red casing marks restricted access.")}</p></details>:null}
        {pois?<details aria-label={t("OSM points of interest key")}><summary>{t("Point styles")}</summary><p>{t("Outdoor landmarks, parking, facilities, food and accommodation. More appear as you zoom in.")}</p></details>:null}
      </section>:null}

      {scanCoverage||controls?<section className="legend-scan-coverage" aria-label={t("Scan coverage key")}>
        <div className="map-tool-toggle"><Typography.Text strong>{t("LiDAR scan coverage")}</Typography.Text>{controls?<Switch size="small" aria-label={t("Show scan coverage")} checked={scanCoverage} onChange={controls.onCoverageVisible}/>:null}</div>
        {scanCoverage?<>
          {controls?<div className="legend-coverage-controls"><Segmented aria-label={t("Coverage source")} value={controls.coverageMode} onChange={controls.onCoverageMode}
            options={[{value:"LIDAR",label:t("LiDAR")}]}/>
            <label>{t("Opacity")} <Slider min={0} max={100} value={Math.round(controls.coverageOpacity*100)} ariaLabelForHandle={t("Scan coverage opacity")} onChange={value=>controls.onCoverageOpacity(value/100)}/></label>
          </div>:null}
          <div className="legend-scan-stages">{(["READY","PUBLISHING","WAITING_PUBLICATION","SCANNING","DOWNLOADING","QUEUED","PARTIAL","AWAITING_DATA"] as const).map(stage=><span className="legend-row" key={stage}>
            <ScanStatusSwatch stage={stage}/>{t(scanStages[stage].label)}</span>)}</div>
          <details><summary>{t("Other states & grid")}</summary>
            {(["VALIDATING","PREPARING","SKIPPED","NO_COVERAGE"] as const).map(stage=><span className="legend-row" key={stage}><ScanStatusSwatch stage={stage}/>{t(scanStages[stage].label)}</span>)}
            <p>{scanCellSize&&scanCellSize!==512?t("{size} m summaries. Zoom in for 512 × 512 m cells.",{size:scanCellSize.toLocaleString(dateLocale)}):t("512 × 512 m scan cells.")} {t("LiDAR scan coverage.")}</p>
            <p>{t("Red: attention. Amber: retrying. Yellow: selected. Paused or stale cells use lower opacity.")}</p>
          </details>
        </>:null}
      </section>:null}

      {controls?<details className="legend-control-group" open={draftMarker||undefined}><summary>{t("Map tools")}{draftMarker?` · ${t("active")}`:""}</summary>{controls.tools}</details>:null}
      {selection?<div className="legend-row"><span className="legend-outline" style={{borderColor:"#facc15"}}/>{t("Selected priority cells")}</div>:null}
      {draftMarker?<div className="legend-row"><span className="legend-symbol" style={{background:"#f97316"}}>⌖</span>{t("Draft marker")}</div>:null}
      {!controls&&!hasAnyLayer?<p>{t("No map layers are displayed.")}</p>:null}
    </div>
  </details>;
}
