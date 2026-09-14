import type { RockdevMapCatalog, RockdevMapSource } from "@topomare/rockdev-contracts";
import { mapSourceCoversPoint, mapSourceCoversViewport } from "./map-catalog-api.js";

export type TerrainDemSource = Extract<RockdevMapSource, { kind: "RASTER_DEM_PMTILES" }> & {
  resolutionClass: "BASE" | "DETAIL" | "RENDER";
  nativeResolutionMetres: number;
  terrainPurpose?: "ANALYSIS" | "VISUALIZATION" | "BOTH" | undefined;
  displayExaggeration?: number | undefined;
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

/** Final safety gate before a source may be handed to MapLibre setTerrain. */
export function isDisplayTerrainSource(
  source: TerrainDemSource | undefined,
): source is TerrainDemSource {
  return source !== undefined && source.terrainPurpose !== "ANALYSIS" &&
    source.resolutionClass !== "DETAIL";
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
  if (catalog.schemaVersion === 3 || catalog.schemaVersion === 4) {
    return dems.filter(source=>isDisplayTerrainSource(source) && mapSourceCoversViewport(source,viewport) &&
      viewport.zoom>=source.minimumZoom && (source.resolutionClass!=="RENDER" || viewport.zoom>=15))
      .sort((a,b)=>a.nativeResolutionMetres-b.nativeResolutionMetres||a.sourceId.localeCompare(b.sourceId))[0];
  }
  // Catalog v1/v2 did not distinguish analytical and visual terrain.  DETAIL
  // is the raw 0.5 m LiDAR and must remain sampling-only for those schemas.
  return dems.find((source) => source.resolutionClass === "BASE");
}

/** Highest-resolution analytical DEM, provided that it covers the entire request. */
export function analyticalTerrainSourceForPoints(
  catalog: RockdevMapCatalog | undefined,
  points: readonly [number, number][],
): TerrainDemSource | undefined {
  if (!catalog || points.length === 0) return undefined;
  const dems = catalog.sources.filter(isTerrainDemSource);
  const analytical = catalog.schemaVersion === 3 || catalog.schemaVersion === 4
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

/** Human map measurements may fall back to a clearly labelled surface model. */
export function mapTerrainSourceForPoints(catalog:RockdevMapCatalog,points:readonly [number,number][]):TerrainDemSource|undefined {
  const analytical=analyticalTerrainSourceForPoints(catalog,points);
  if(analytical)return analytical;
  if(catalog.schemaVersion!==4||points.length===0)return;
  const sources: RockdevMapSource[] = catalog.sources;
  return sources.filter(isTerrainDemSource).filter(s=>"terrainModel" in s&&s.terrainModel==="DSM"&&
    s.terrainPurpose==="VISUALIZATION"&&coversAll(s,points)).sort((a,b)=>a.nativeResolutionMetres-b.nativeResolutionMetres)[0];
}
