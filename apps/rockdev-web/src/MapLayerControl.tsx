import type { RockdevMapCatalog } from "@topomare/rockdev-contracts";
import { Button, Card, Checkbox, Select, Space, Switch, Typography } from "antd";
import { ChartSpline, Mountain, Ruler } from "lucide-react";

export type TerrainTool = "NONE" | "ELEVATION" | "PROFILE";

export function MapLayerControl({
  catalog,
  baseSourceId,
  overlaySourceIds,
  terrainEnabled,
  terrainTool,
  onBaseSourceChange,
  onOverlaySourceIdsChange,
  onTerrainEnabledChange,
  onTerrainToolChange,
}: {
  catalog: RockdevMapCatalog;
  baseSourceId?: string;
  overlaySourceIds: string[];
  terrainEnabled: boolean;
  terrainTool: TerrainTool;
  onBaseSourceChange: (sourceId: string) => void;
  onOverlaySourceIdsChange: (sourceIds: string[]) => void;
  onTerrainEnabledChange: (enabled: boolean) => void;
  onTerrainToolChange: (tool: TerrainTool) => void;
}) {
  const bases = catalog.sources.filter((source) =>
    source.role === "VECTOR_BASEMAP" || source.role === "SATELLITE_BASEMAP" ||
    source.role === "IMAGERY_BASEMAP");
  const overlays = catalog.sources.filter((source) =>
    source.role === "LIDAR_SLOPE" || source.role === "LIDAR_CONTOURS" ||
    source.role === "TRAIL_OVERLAY");
  const dem = catalog.sources.find((source) => source.role === "LIDAR_DEM" &&
    source.kind === "RASTER_DEM_PMTILES" && source.resolutionClass === "BASE");
  return (
    <Card size="small" className="map-layer-control" title="Map layers">
      <Space direction="vertical" className="site-detail-stack" size="small">
        <Select
          aria-label="Basemap"
          value={baseSourceId ?? null}
          options={bases.map((source) => ({
            value: source.sourceId,
            label: `${source.role === "VECTOR_BASEMAP" ? "Vector" : "Imagery"} · ${source.title}`,
          }))}
          onChange={onBaseSourceChange}
        />
        {overlays.length > 0 ? (
          <Checkbox.Group
            value={overlaySourceIds}
            options={overlays.map((source) => ({ label: source.title, value: source.sourceId }))}
            onChange={(values) => onOverlaySourceIdsChange(values.map(String))}
          />
        ) : null}
        {dem ? (
          <>
            <Space>
              <Switch checked={terrainEnabled} onChange={onTerrainEnabledChange} />
              <Typography.Text><Mountain size={14} /> 3D terrain</Typography.Text>
            </Space>
            <Space wrap>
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
      </Space>
    </Card>
  );
}
