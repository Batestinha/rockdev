import type { RockdevMapCatalog, RockdevMapSource } from "@topomare/rockdev-contracts";
import { mapSourceCoversPoint } from "./map-catalog-api.js";

export type TerrainDemSource = Extract<RockdevMapSource, { kind: "RASTER_DEM_PMTILES" }> & {
  resolutionClass: "BASE" | "DETAIL";
  nativeResolutionMetres: number;
};

export interface TerrainViewport {
  west: number;
  south: number;
  east: number;
  north: number;
  zoom: number;
}

export function isTerrainDemSource(source: RockdevMapSource): source is TerrainDemSource {
  return source.kind === "RASTER_DEM_PMTILES" &&
    source.resolutionClass !== undefined && source.nativeResolutionMetres !== undefined;
}

export function terrainSourceForViewport(
  catalog: RockdevMapCatalog | undefined,
  viewport: TerrainViewport,
): TerrainDemSource | undefined {
  if (!catalog) return undefined;
  const dems = catalog.sources.filter(isTerrainDemSource);
  const base = dems.find((source) => source.resolutionClass === "BASE");
  const detail = dems.find((source) => source.resolutionClass === "DETAIL");
  if (!base) return undefined;
  if (!detail || viewport.zoom < 15) return base;
  const corners: [number, number][] = [
    [viewport.west, viewport.south], [viewport.west, viewport.north],
    [viewport.east, viewport.south], [viewport.east, viewport.north],
  ];
  return corners.every((corner) => mapSourceCoversPoint(detail, corner)) ? detail : base;
}
