import type { RockdevMapCatalog } from "@topomare/rockdev-contracts";
import { Button, Checkbox, Collapse, Select, Space, Switch, Typography } from "antd";
import { ChartSpline, Mountain, Radar, Ruler } from "lucide-react";

export type TerrainTool = "NONE" | "ELEVATION" | "PROFILE";

export function MapLayerControl({
  catalog,
  baseSourceId,
  overlaySourceIds,
  terrainEnabled,
  terrainTool,
  detectorAvailable = false,
  detectorEnabled = false,
  detectorMessage,
  onDetectorRefresh,
  onBaseSourceChange,
  onOverlaySourceIdsChange,
  onTerrainEnabledChange,
  onTerrainToolChange,
  onDetectorEnabledChange,
}: {
  catalog: RockdevMapCatalog;
  baseSourceId?: string;
  overlaySourceIds: string[];
  terrainEnabled: boolean;
  terrainTool: TerrainTool;
  detectorAvailable?: boolean;
  detectorEnabled?: boolean;
  detectorMessage?: string;
  onDetectorRefresh?: () => void;
  onBaseSourceChange: (sourceId: string) => void;
  onOverlaySourceIdsChange: (sourceIds: string[]) => void;
  onTerrainEnabledChange: (enabled: boolean) => void;
  onTerrainToolChange: (tool: TerrainTool) => void;
  onDetectorEnabledChange?: (enabled: boolean) => void;
}) {
  const bases = catalog.sources.filter((source) =>
    source.role === "VECTOR_BASEMAP" || source.role === "SATELLITE_BASEMAP" ||
    source.role === "IMAGERY_BASEMAP");
  const overlays = catalog.sources.filter((source) =>
    source.role === "LIDAR_SLOPE" || source.role === "LIDAR_CONTOURS" ||
    source.role === "TRAIL_OVERLAY" || source.role === "GEOLOGY_OVERLAY");
  const trail = overlays.find((source) => source.role === "TRAIL_OVERLAY");
  const geology = overlays.find((source) => source.role === "GEOLOGY_OVERLAY");
  const terrainOverlays = overlays.filter((source) =>
    source.role !== "TRAIL_OVERLAY" && source.role !== "GEOLOGY_OVERLAY");
  const dem = catalog.sources.find((source) => source.role === "LIDAR_DEM" &&
    source.kind === "RASTER_DEM_PMTILES" && source.resolutionClass === "BASE");
  const setOverlayEnabled = (sourceId: string, enabled: boolean) => {
    const next = new Set(overlaySourceIds);
    if (enabled) next.add(sourceId);
    else next.delete(sourceId);
    onOverlaySourceIdsChange([...next]);
  };
  return (
    <div className="map-layer-control">
      <Space direction="vertical" className="site-detail-stack" size="small">
        <Typography.Text strong>Basemap</Typography.Text>
        <Select
          aria-label="Basemap"
          value={baseSourceId ?? null}
          options={bases.map((source) => ({
            value: source.sourceId,
            label: `${source.role === "VECTOR_BASEMAP" ? "Vector" :
              source.sourceId === "arrabida-ortofotos-2025" ? "Ortofotos" : "Imagery"} · ${source.title}`,
          }))}
          onChange={onBaseSourceChange}
        />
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
            <Typography.Text>Geology · LNEG 38-B</Typography.Text>
            <Switch
              size="small"
              aria-label="Show Geology · LNEG 38-B"
              checked={overlaySourceIds.includes(geology.sourceId)}
              onChange={(enabled) => setOverlayEnabled(geology.sourceId, enabled)}
            />
          </div>
        ) : null}
        <div className="map-tool-toggle">
          <Typography.Text><Radar size={14} /> LiDAR candidates</Typography.Text>
          <Switch
            size="small"
            aria-label="Show LiDAR candidates"
            aria-describedby={detectorMessage ? "detector-layer-message" : undefined}
            disabled={!detectorAvailable}
            checked={detectorAvailable && detectorEnabled}
            onChange={(enabled) => onDetectorEnabledChange?.(enabled)}
          />
        </div>
        {detectorMessage ? (
          <Typography.Text id="detector-layer-message" role="status" type="secondary">
            {detectorMessage}
            {onDetectorRefresh ? <Button type="link" size="small" onClick={onDetectorRefresh}
              aria-label="Refresh LiDAR candidates">Refresh</Button> : null}
          </Typography.Text>
        ) : null}
        {dem ? (
          <>
            <div className="map-tool-toggle">
              <Typography.Text><Mountain size={14} /> 3D terrain</Typography.Text>
              <Switch
                size="small"
                aria-label="Enable 3D terrain"
                checked={terrainEnabled}
                onChange={onTerrainEnabledChange}
              />
            </div>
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
        {terrainOverlays.length > 0 ? (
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
