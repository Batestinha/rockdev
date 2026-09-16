import type { DiscoveryMapMarker, RockdevMapCatalog } from "@topomare/rockdev-contracts";
import { candidateGroupPresentation, candidatePresentation } from "./presentation-registry.js";
import { DiscoveryCandidateSymbol } from "./DiscoveryCandidateSymbol.js";
import { Button, Checkbox, Collapse, Select, Space, Switch, Typography } from "antd";
import { ChartSpline, Mountain, Radar, Ruler } from "lucide-react";
import { DEFAULT_POI_CATEGORIES, POI_CATEGORIES } from "./map-annotations.js";

import type { MapViewMode } from "./map-view-policy.js";

export type TerrainTool = "NONE" | "ELEVATION" | "PROFILE";

export function MapLayerControl({
  catalog,
  baseSourceId,
  overlaySourceIds,
  viewMode, threeDUnavailableReason, threeDLoading = false, googleLabelsEnabled = true, onGoogleLabelsChange,
  terrainTool,
  detectorAvailable = false,
  detectorEnabled = false,
  detectorMessage,
  onDetectorRefresh,
  onBaseSourceChange,
  onOverlaySourceIdsChange,
  onViewModeChange,
  onTerrainToolChange,
  onDetectorEnabledChange,
  detectorKind, onDetectorKindChange,
  namesEnabled = true, poisEnabled = true, poiCategories = DEFAULT_POI_CATEGORIES,
  hillshadeEnabled = false,
  onNamesEnabledChange, onPoisEnabledChange, onPoiCategoriesChange, onHillshadeEnabledChange,
}: {
  catalog: RockdevMapCatalog;
  baseSourceId?: string;
  overlaySourceIds: string[];
  viewMode: MapViewMode;
  threeDUnavailableReason?: string;
  threeDLoading?: boolean;
  googleLabelsEnabled?: boolean;
  onGoogleLabelsChange?: (enabled: boolean) => void;
  terrainTool: TerrainTool;
  detectorAvailable?: boolean;
  detectorEnabled?: boolean;
  detectorMessage?: string;
  onDetectorRefresh?: () => void;
  onBaseSourceChange: (sourceId: string) => void;
  onOverlaySourceIdsChange: (sourceIds: string[]) => void;
  onViewModeChange: (mode: MapViewMode) => void;
  onTerrainToolChange: (tool: TerrainTool) => void;
  onDetectorEnabledChange?: (enabled: boolean) => void;
  detectorKind?: DiscoveryMapMarker["candidateKind"];
  onDetectorKindChange?: (kind: DiscoveryMapMarker["candidateKind"] | undefined) => void;
  namesEnabled?: boolean; poisEnabled?: boolean; poiCategories?: readonly string[];
  hillshadeEnabled?: boolean;
  onNamesEnabledChange?: (enabled: boolean) => void;
  onPoisEnabledChange?: (enabled: boolean) => void;
  onPoiCategoriesChange?: (categories: string[]) => void;
  onHillshadeEnabledChange?: (enabled: boolean) => void;
}) {
  const bases = catalog.sources.filter((source) =>
    (catalog.schemaVersion!==4 || source.role==="VECTOR_BASEMAP" || ("mosaic" in source && source.mosaic)) && (
    source.role === "VECTOR_BASEMAP" || source.role === "SATELLITE_BASEMAP" ||
    source.role === "IMAGERY_BASEMAP"));
  const overlays = catalog.sources.filter((source) =>
    source.role === "LIDAR_SLOPE" || source.role === "LIDAR_CONTOURS" ||
    source.role === "TRAIL_OVERLAY" || source.role === "GEOLOGY_OVERLAY");
  const trail = overlays.find((source) => source.role === "TRAIL_OVERLAY");
  const geology = overlays.find((source) => source.role === "GEOLOGY_OVERLAY");
  const terrainOverlays = overlays.filter((source) =>
    source.role !== "TRAIL_OVERLAY" && source.role !== "GEOLOGY_OVERLAY");
  const dem = catalog.sources.find((source) => source.kind === "RASTER_DEM_PMTILES" &&
    "terrainPurpose" in source && source.terrainPurpose !== "ANALYSIS" && source.resolutionClass !== "DETAIL");
  const setOverlayEnabled = (sourceId: string, enabled: boolean) => {
    const next = new Set(overlaySourceIds);
    if (enabled) next.add(sourceId);
    else next.delete(sourceId);
    onOverlaySourceIdsChange([...next]);
  };
  return (
    <div className="map-layer-control">
      <Space direction="vertical" className="site-detail-stack" size="small">
        <div className="map-tool-toggle">
          <Typography.Text><Mountain size={14}/> 3D view</Typography.Text>
          <Switch size="small" aria-label="Enable Google 3D view" checked={viewMode === "GOOGLE_3D"}
            disabled={!!threeDUnavailableReason} aria-describedby={threeDUnavailableReason ? "google-3d-unavailable" : undefined}
            onChange={enabled => onViewModeChange(enabled ? "GOOGLE_3D" : "DGT_2D")}/>
        </div>
        {threeDUnavailableReason ? <Typography.Text id="google-3d-unavailable" type="secondary">{threeDUnavailableReason}</Typography.Text> : null}
        {threeDLoading && viewMode === "GOOGLE_3D" ? <Typography.Text role="status">Loading Google 3D…</Typography.Text> : null}
        {viewMode === "GOOGLE_3D" ? <>
          <Typography.Text type="secondary">Google 3D · Browse and select locations. Drawing and measurements open in 2D.</Typography.Text>
          <div className="map-tool-toggle"><Typography.Text>Google labels</Typography.Text>
            <Switch size="small" aria-label="Show Google labels" checked={googleLabelsEnabled} onChange={enabled => onGoogleLabelsChange?.(enabled)}/></div>
        </> : <>
        <Typography.Text strong>Basemap</Typography.Text>
        <Select
          aria-label="Basemap"
          value={baseSourceId ?? null}
          options={bases.map((source) => ({
            value: source.sourceId,
            label: source.title,
          }))}
          onChange={onBaseSourceChange}
        />
        <div className="map-tool-toggle">
          <Typography.Text>Place & street names</Typography.Text>
          <Switch size="small" aria-label="Show place and street names" checked={namesEnabled} onChange={enabled => onNamesEnabledChange?.(enabled)}/>
        </div>
        <div className="map-tool-toggle">
          <Typography.Text>Points of interest</Typography.Text>
          <Switch size="small" aria-label="Show points of interest" checked={poisEnabled} onChange={enabled => onPoisEnabledChange?.(enabled)}/>
        </div>
        {poisEnabled ? <Select mode="multiple" aria-label="Point of interest categories" value={[...poiCategories]}
          options={POI_CATEGORIES.map(category => ({ value: category.value, label: category.label }))}
          maxTagCount="responsive" onChange={categories => onPoiCategoriesChange?.(categories)}/> : null}
        {trail ? (
          <div className="map-tool-toggle">
            <Typography.Text>Trails</Typography.Text>
            <Switch
              size="small"
              aria-label="Show trails"
              checked={overlaySourceIds.includes(trail.sourceId)}
              onChange={(enabled) => setOverlayEnabled(trail.sourceId, enabled)}
            />
          </div>
        ) : null}
        {geology ? (
          <div className="map-tool-toggle">
            <Typography.Text>Geology</Typography.Text>
            <Switch
              size="small"
              aria-label="Show geology"
              checked={overlaySourceIds.includes(geology.sourceId)}
              onChange={(enabled) => setOverlayEnabled(geology.sourceId, enabled)}
            />
          </div>
        ) : null}
        </>}
        <div className="map-tool-toggle">
          <Typography.Text><Radar size={14} /> Boulder discovery</Typography.Text>
          <Switch
            size="small"
            aria-label="Show discovery candidates"
            aria-describedby={detectorMessage ? "detector-layer-message" : undefined}
            disabled={!detectorAvailable}
            checked={detectorAvailable && detectorEnabled}
            onChange={(enabled) => onDetectorEnabledChange?.(enabled)}
          />
        </div>
        {onDetectorKindChange ? <div className="discovery-kind-filter">
          <Typography.Text>Candidate kind</Typography.Text>
          <Select<DiscoveryMapMarker["candidateKind"]> allowClear aria-label="Candidate kind" placeholder="All candidate kinds"
            value={detectorKind ?? null} onChange={onDetectorKindChange}
            options={Object.values(candidateGroupPresentation).map(group => ({
              label: <span style={{display:"block",whiteSpace:"normal",lineHeight:1.4}}>{group.label}</span>,
              options: group.kinds.map(kind => ({ value: kind,
                label: <span className="discovery-kind-option"><DiscoveryCandidateSymbol kind={kind} size={28}/>{candidatePresentation[kind].label}</span> })),
            }))}/>
        </div> : null}
        {detectorEnabled?<Typography.Text type="secondary">Direct candidates: boulders and short cliffs, 2–5 m high. Rockfall search locations: source cliff over 5 m.</Typography.Text>:null}
        {detectorMessage ? (
          <Typography.Text id="detector-layer-message" role="status" type="secondary">
            {detectorMessage}
            {onDetectorRefresh ? <Button type="link" size="small" onClick={onDetectorRefresh}
              aria-label="Refresh discovery candidates">Refresh</Button> : null}
          </Typography.Text>
        ) : null}
        {dem ? (
          <>
            {viewMode === "DGT_2D" ? <div className="map-tool-toggle">
              <Typography.Text>Hillshade</Typography.Text>
              <Switch size="small" aria-label="Show hillshade" checked={hillshadeEnabled} onChange={enabled => onHillshadeEnabledChange?.(enabled)}/>
            </div> : null}
            <Space wrap className="map-measure-tools">
              <Button
                size="small"
                type={terrainTool === "ELEVATION" ? "primary" : "default"}
                icon={<Ruler size={14} />}
                onClick={() => onTerrainToolChange(terrainTool === "ELEVATION" ? "NONE" : "ELEVATION")}
              >Elevation</Button>
              <Button
                size="small"
                type={terrainTool === "PROFILE" ? "primary" : "default"}
                icon={<ChartSpline size={14} />}
                onClick={() => onTerrainToolChange(terrainTool === "PROFILE" ? "NONE" : "PROFILE")}
              >Profile</Button>
            </Space>
          </>
        ) : null}
        {viewMode === "DGT_2D" && terrainOverlays.length > 0 ? (
          <Collapse
            size="small"
            ghost
            className="map-tool-advanced"
            items={[{
              key: "terrain-overlays",
              label: "Slope & contours",
              children: (
                <Checkbox.Group
                  value={overlaySourceIds}
                  options={terrainOverlays.map((source) => ({
                    label: source.title,
                    value: source.sourceId,
                  }))}
                  onChange={(values) => {
                    const terrainIds = new Set(terrainOverlays.map((source) => source.sourceId));
                    onOverlaySourceIdsChange([
                      ...overlaySourceIds.filter((sourceId) => !terrainIds.has(sourceId)),
                      ...values.map(String),
                    ]);
                  }}
                />
              ),
            }]}
          />
        ) : null}
      </Space>
    </div>
  );
}
