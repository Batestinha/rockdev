import { Typography } from "antd";
import { DiscoveryCandidateSymbol } from "./DiscoveryCandidateSymbol.js";
import {scanStages} from './discovery-progress.js';
import {ScanStatusSwatch} from './ScanStatusSwatch.js';
import {
  candidateGroupPresentation, candidatePresentation, candidateStatusPresentation, lifecyclePresentation,
  mapOverlayPresentation, placeKindPresentation, RESTRICTED_TRAIL_CASING,
  trailPresentation,
} from "./presentation-registry.js";

function Swatch({ color, glyph, line, dash }: {
  color: string; glyph?: string; line?: boolean; dash?: readonly number[];
}) {
  return line
    ? <span className="legend-line" style={{ borderColor: color,
        borderStyle: dash?.includes(0) ? "solid" : "dashed" }} aria-hidden="true" />
    : <span className="legend-symbol" style={{ background: color }} aria-hidden="true">{glyph}</span>;
}

export function MapLegend({scanCoverage=false,scanCellSize}:{scanCoverage?:boolean;scanCellSize?:number}) {
  return (
    <aside className="rockdev-map-legend" aria-label="Complete map legend" tabIndex={0}>
      <Typography.Text strong>Map legend</Typography.Text>
      {scanCoverage?<section className="legend-scan-coverage" aria-label="Scan coverage key">
        <Typography.Text strong>Scan coverage</Typography.Text>
        <div className="legend-scan-stages">{(['READY','PUBLISHING','WAITING_PUBLICATION','SCANNING','DOWNLOADING','QUEUED','PARTIAL','AWAITING_DATA'] as const).map(stage=><span className="legend-row" key={stage}>
          <ScanStatusSwatch stage={stage}/>{scanStages[stage].label}</span>)}
        </div>
        <details><summary>Other scan states & grid</summary>
          {(['VALIDATING','PREPARING','SKIPPED','NO_COVERAGE'] as const).map(stage=><span className="legend-row" key={stage}>
            <ScanStatusSwatch stage={stage}/>{scanStages[stage].label}</span>)}
          <Typography.Text type="secondary">{scanCellSize?(scanCellSize===512?'512 × 512 m scan cells.':`${scanCellSize.toLocaleString()} m summaries of 512 m scan cells. Zoom in for individual cells.`):'Each scan processes a 512 × 512 m cell.'} Square outlines stay fixed. Source data can have gaps inside a cell. LiDAR and imagery scan separately.</Typography.Text>
          <Typography.Text type="secondary">Yellow outline: selected. Red outline: needs attention. Paused or stale results retain their status colours.</Typography.Text>
        </details>
      </section>:null}
      <details className="legend-additional" open={!scanCoverage}><summary>Candidates & other map features</summary>
      {Object.values(candidateGroupPresentation).map(group => <div className="legend-candidate-group" role="group" aria-label={group.label} key={group.label}>
        <Typography.Text className="legend-heading">{group.label}</Typography.Text>
        {group.kinds.map(kind => <span className="legend-row legend-discovery-row" key={kind}>
          <DiscoveryCandidateSymbol kind={kind}/>{candidatePresentation[kind].label}
        </span>)}
        <Typography.Text type="secondary">{group.heightLabel}</Typography.Text>
      </div>)}
      <Typography.Text className="legend-heading">Review badge</Typography.Text>
      <div className="legend-review-states">{Object.values(candidateStatusPresentation).map(item => <span className="legend-row" key={item.label}>
        <Swatch color={item.color} glyph={item.glyph}/>{item.label}
      </span>)}</div>
      <Typography.Text className="legend-safety">Numbered groups keep nearby candidates together. Select a group to inspect each candidate.</Typography.Text>
      <details className="legend-additional"><summary>Places, trails & map tools</summary>
      <Typography.Text className="legend-heading">Place lifecycle · primary glyph</Typography.Text>
      {Object.values(lifecyclePresentation).map((item) => <span className="legend-row" key={item.label}>
        <Swatch color={item.color} glyph={item.glyph} />{item.label}
      </span>)}
      <Typography.Text className="legend-heading">Place kind · compact badge</Typography.Text>
      {Object.entries(placeKindPresentation).map(([kind, item]) => <span className="legend-row" key={item.label}>
        {kind === "BOULDER"
          ? <span className="legend-boulder-symbol" aria-hidden="true">
              <img src="/icons/boulder.svg" alt="" />
            </span>
          : <Swatch color="#102a43" glyph={item.badge} />}
        {item.label}
      </span>)}
      <Typography.Text className="legend-heading">OSM trail rendering</Typography.Text>
      {Object.values(trailPresentation).map((item) => <span className="legend-row" key={item.label}>
        <Swatch color={item.color} line dash={item.dash} />{item.label}
      </span>)}
      <span className="legend-row"><Swatch color={RESTRICTED_TRAIL_CASING} line />Private / prohibited casing</span>
      <Typography.Text className="legend-heading">Map interaction</Typography.Text>
      {Object.values(mapOverlayPresentation).map((item) => <span className="legend-row" key={item.label}>
        <Swatch color={item.color} line={item.label.includes("route") || item.label.includes("profile") || item.label.includes("bounds")} />{item.label}
      </span>)}
      <Typography.Text type="secondary" className="legend-safety">
        Trail access is advisory—obey signs and landowner restrictions. Review status describes evidence decisions;
        analysis and visualization terrain describe DEM purpose and are not review states.
      </Typography.Text>
      </details>
      </details>
    </aside>
  );
}
