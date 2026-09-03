import type { RockdevMapCatalog, RockdevMapSource } from "@topomare/rockdev-contracts";
import { mapSourceCoversPoint } from "./map-catalog-api.js";

export type TerrainDemSource = Extract<RockdevMapSource, { kind: "RASTER_DEM_PMTILES" }> & {
  resolutionClass: "BASE" | "DETAIL" | "RENDER";
  nativeResolutionMetres: number;
  terrainPurpose?: "ANALYSIS" | "VISUALIZATION" | "BOTH";
  displayExaggeration?: number;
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

function viewportCorners(viewport: TerrainViewport): [number, number][] {
  return [
    [viewport.west, viewport.south], [viewport.west, viewport.north],
    [viewport.east, viewport.south], [viewport.east, viewport.north],
  ];
}

function coversAll(source: TerrainDemSource, points: readonly [number, number][]): boolean {
  return points.every((point) => mapSourceCoversPoint(source, point));
}

export function terrainSourceForViewport(
  catalog: RockdevMapCatalog | undefined,
  viewport: TerrainViewport,
): TerrainDemSource | undefined {
  if (!catalog) return undefined;
  const dems = catalog.sources.filter(isTerrainDemSource);
  if (catalog.schemaVersion === 3) {
    const render = dems.find((source) => source.resolutionClass === "RENDER" &&
      (source.terrainPurpose === "VISUALIZATION" || source.terrainPurpose === "BOTH"));
    const regional = dems.find((source) => source.resolutionClass === "BASE" &&
      source.terrainPurpose === "BOTH") ?? dems.find((source) =>
        source.terrainPurpose === "VISUALIZATION" || source.terrainPurpose === "BOTH");
    if (render && viewport.zoom >= 15 && coversAll(render, viewportCorners(viewport))) return render;
    return regional;
  }
  const base = dems.find((source) => source.resolutionClass === "BASE");
  const detail = dems.find((source) => source.resolutionClass === "DETAIL");
  if (!base) return undefined;
  if (!detail || viewport.zoom < 15) return base;
  return coversAll(detail, viewportCorners(viewport)) ? detail : base;
}

/** Highest-resolution analytical DEM, provided that it covers the entire request. */
export function analyticalTerrainSourceForPoints(
  catalog: RockdevMapCatalog | undefined,
  points: readonly [number, number][],
): TerrainDemSource | undefined {
  if (!catalog || points.length === 0) return undefined;
  const dems = catalog.sources.filter(isTerrainDemSource);
  const analytical = catalog.schemaVersion === 3
    ? dems.filter((source) => source.terrainPurpose === "ANALYSIS" || source.terrainPurpose === "BOTH")
    : dems;
  const detail = analytical
    .filter((source) => source.resolutionClass === "DETAIL" && coversAll(source, points))
    .sort((left, right) => right.maximumZoom - left.maximumZoom ||
      left.nativeResolutionMetres - right.nativeResolutionMetres)[0];
  if (detail) return detail;
  return analytical
    .filter((source) => source.resolutionClass === "BASE" && coversAll(source, points))
    .sort((left, right) => right.maximumZoom - left.maximumZoom)[0];
}
