import type { RockdevMapCatalog, RockdevMapSource } from "@topomare/rockdev-contracts";
import { mapSourceCoversPoint, mapSourceCoversViewport, mapSourceIntersectsViewport } from "./map-catalog-api.js";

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
  purpose: 'TERRAIN' | 'HILLSHADE' = 'TERRAIN',
): TerrainDemSource | undefined {
  if (!catalog || ![4,5,6].includes(catalog.schemaVersion)) return undefined;
  const sources: RockdevMapSource[] = catalog.sources;
  const dems = sources.filter(isTerrainDemSource);
  return dems.filter(source=>isDisplayTerrainSource(source) &&
    (purpose==='HILLSHADE'?mapSourceIntersectsViewport(source,viewport):mapSourceCoversViewport(source,viewport)) &&
    // The close-range RENDER guard protects displaced terrain. Flat hillshade
    // uses each display archive's published minimum zoom; the national 10 m
    // product includes overview tiles and must not disappear below zoom 15.
    viewport.zoom>=source.minimumZoom && (purpose==='HILLSHADE'||source.resolutionClass!=="RENDER" || viewport.zoom>=15))
    .sort((a,b)=>Number(mapSourceCoversViewport(b,viewport))-Number(mapSourceCoversViewport(a,viewport))||
      a.nativeResolutionMetres-b.nativeResolutionMetres||a.sourceId.localeCompare(b.sourceId))[0];
}

/** Highest-resolution analytical DEM, provided that it covers the entire request. */
export function analyticalTerrainSourceForPoints(
  catalog: RockdevMapCatalog | undefined,
  points: readonly [number, number][],
): TerrainDemSource | undefined {
  if (!catalog || ![4,5,6].includes(catalog.schemaVersion) || points.length === 0) return undefined;
  const sources: RockdevMapSource[] = catalog.sources;
  const dems = sources.filter(isTerrainDemSource);
  const analytical = dems.filter((source) => source.terrainPurpose === "ANALYSIS" || source.terrainPurpose === "BOTH");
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
  if(![4,5,6].includes(catalog.schemaVersion)||points.length===0)return;
  const sources: RockdevMapSource[] = catalog.sources;
  return sources.filter(isTerrainDemSource).filter(s=>"terrainModel" in s&&s.terrainModel==="DSM"&&
    s.terrainPurpose==="VISUALIZATION"&&coversAll(s,points)).sort((a,b)=>a.nativeResolutionMetres-b.nativeResolutionMetres)[0];
}
