import { Typography } from "antd";
import { DiscoveryCandidateSymbol } from "./DiscoveryCandidateSymbol.js";
import {scanStages} from './discovery-progress.js';
import {scanCoverageStyle} from './discovery-coverage-layer.js';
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
      {scanCoverage?<details open className="legend-additional"><summary>Scan coverage</summary>
        <Typography.Text type="secondary">Coloured areas show scan status. Select an area for details.</Typography.Text>
        <div className="legend-scan-stages">{Object.entries(scanStages).map(([key,stage])=>{
          const style=scanCoverageStyle(key as keyof typeof scanStages);
          return <span className="legend-row" key={stage.label}>
            <svg width="24" height="18" viewBox="0 0 24 18" aria-hidden="true"><rect x="1" y="1" width="22" height="16"
              fill={style.color} fillOpacity={style.opacity} stroke={style.color} strokeOpacity="0.7"
              strokeWidth={key==='SCANNING'?2.5:1} strokeDasharray={style.dashed?'3 3':undefined}/></svg>{stage.label}</span>;})}
        </div>
        <Typography.Text type="secondary">Dashed: waiting or partial. Grey: paused or stale. Red: needs attention.</Typography.Text>
        <Typography.Text type="secondary">{scanCellSize?(scanCellSize===512?'Grid: 512 × 512 m scan cells.':`Grid: ${scanCellSize/1000} × ${scanCellSize/1000} km summaries of 512 m scan cells.`):'Each scan processes a 512 × 512 m cell.'} Areas are clipped to source coverage and land. LiDAR and imagery scan separately.</Typography.Text>
      </details>:null}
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
    </aside>
  );
}
