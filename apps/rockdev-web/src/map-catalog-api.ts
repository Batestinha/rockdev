import {mapSourceCoversPoint,mapSourceCoversViewport} from '@topomare/rockexplorer/map/coverage';
export {mapSourceCoversPoint,mapSourceCoversViewport,mapSourceIntersectsViewport,mapAreaCoversPoint} from '@topomare/rockexplorer/map/coverage';
import { portableImagery } from "./portable-map-registry.js";
import {
  RockdevNationalMapCatalogSchema,
  type RockdevGeoJsonArea,
  type RockdevMapCatalog,
  type RockdevMapSource,
} from "@topomare/rockdev-contracts";
import { apiRequest } from "@topomare/rockdev-web-ui";
import { parseServerContract } from "./server-contract.js";
import { discardResponseBody } from "./http-response.js";

export async function loadMapCatalog(signal?: AbortSignal): Promise<import("@topomare/rockdev-contracts").RockdevNationalMapCatalog> {
  let response = await apiRequest(
    "/v6/rockdev/map-catalog",
    signal ? { signal } : undefined,
  );
  if(response.status===404){await discardResponseBody(response);response=await apiRequest("/v5/rockdev/map-catalog",signal?{signal}:undefined);}
  if(response.status===404){await discardResponseBody(response);response=await apiRequest("/v4/rockdev/map-catalog",signal?{signal}:undefined);}
  if (!response.ok) { await discardResponseBody(response); throw new Error(`map data request failed (${response.status})`); }
  return parseServerContract(RockdevNationalMapCatalogSchema, await response.json(), "map data");
}

export function isImageryRole(role: RockdevMapSource["role"]): boolean {
  return role === "SATELLITE_BASEMAP" || role === "IMAGERY_BASEMAP";
}

export function mapStyleSources(
  catalog: RockdevMapCatalog,
  baseSourceId: string | undefined,
  overlaySourceIds: string[],
  includeDem: boolean,
  viewport?: { west: number; south: number; east: number; north: number; zoom: number },
): RockdevMapSource[] {
  const requested = new Set([baseSourceId, ...overlaySourceIds].filter(Boolean));
  for (const annotations of catalog.sources.filter(source => source.kind === "VECTOR_PMTILES" &&
    source.role === "VECTOR_BASEMAP" && source.vectorSchema === "PROTOMAPS")) requested.add(annotations.sourceId);
  if (includeDem) {
    const covered=catalog.sources.filter((source):source is Extract<RockdevMapSource,{kind:"RASTER_DEM_PMTILES"}> => source.kind === "RASTER_DEM_PMTILES" &&
      viewport!==undefined && source.minimumZoom <= Math.ceil(viewport.zoom) && mapSourceCoversViewport(source, viewport));
    const base=covered.filter(source=>source.resolutionClass==="BASE")
      .sort((left,right)=>(left.nativeResolutionMetres??Infinity)-(right.nativeResolutionMetres??Infinity)||left.sourceId.localeCompare(right.sourceId))[0];
    for (const dem of covered) {
      if(dem.resolutionClass==="BASE"&&dem!==base)continue;
      requested.add(dem.sourceId);
    }
  }
  return catalog.sources.filter((source) => requested.has(source.sourceId));
}

export function residentMapStyleSources(catalog: RockdevMapCatalog): RockdevMapSource[] {
  return catalog.sources.filter((source) =>
    source.role === "VECTOR_BASEMAP" || isImageryRole(source.role) ||
    source.role === "LIDAR_DEM" || source.role === "LIDAR_SLOPE" ||
    source.role === "LIDAR_CONTOURS" || source.role === "TRAIL_OVERLAY" ||
    source.role === "GEOLOGY_OVERLAY");
}

export function compositeOnlineZoomRange(
  source: Extract<RockdevMapSource, { kind: "COMPOSITE_IMAGERY" }>,
): { minimumZoom: number; maximumZoom: number } {
  return compositeArchiveZoomRange(source);
}

export function compositeArchiveZoomRange(
  source: Extract<RockdevMapSource, { kind: "COMPOSITE_IMAGERY" }>,
): { minimumZoom: number; maximumZoom: number } {
  return {
    minimumZoom: source.minimumZoom,
    maximumZoom: source.maximumZoom,
  };
}

export function wmsTileUrl(source: {
  baseUrl: string;
  version: "1.1.1";
  layers: string;
  styles: string;
  format: "image/png" | "image/jpeg";
  spatialReference: "EPSG:3857";
  tileSize: 256 | 512;
}): string {
  const query = new URLSearchParams({
    service: "WMS", request: "GetMap", version: source.version,
    layers: source.layers, styles: source.styles, format: source.format,
    transparent: source.format === "image/png" ? "true" : "false",
    srs: source.spatialReference, width: String(source.tileSize), height: String(source.tileSize),
  });
  return `${source.baseUrl}?${query.toString()}&bbox={bbox-epsg-3857}`;
}

export function mapLibreRasterSource(
  source: Extract<RockdevMapSource, {
    kind: "RASTER_PMTILES" | "GEOLOGY_RASTER_PMTILES" | "COMPOSITE_IMAGERY" |
      "XYZ_RASTER" | "WMS_RASTER";
  }>,
): Record<string, unknown> {
  if (source.kind === "RASTER_PMTILES" || source.kind === "GEOLOGY_RASTER_PMTILES") {
    return {
      type: "raster",
      url: `pmtiles://${source.archiveUrl}`,
      tileSize: source.tileSize,
      minzoom: source.minimumZoom,
      maxzoom: source.maximumZoom,
    };
  }
  if (source.kind === "COMPOSITE_IMAGERY") {
    return {
      type: "raster",
      url: `pmtiles://${source.archiveUrl}`,
      tileSize: source.tileSize,
      minzoom: source.minimumZoom,
      maxzoom: source.maximumZoom,
    };
  }
  if (source.kind === "XYZ_RASTER") {
    const mounted=portableImagery(source.sourceId,source.sourceVersion);
    if(mounted)return {type:"raster",url:`pmtiles://${mounted.url}`,tileSize:source.tileSize,
      minzoom:mounted.minimumZoom,maxzoom:mounted.maximumZoom};
    return {
      type: "raster",
      tiles: [source.urlTemplate],
      tileSize: source.tileSize,
      minzoom: source.minimumZoom,
      maxzoom: source.maximumZoom,
    };
  }
  return {
    type: "raster",
    tiles: [wmsTileUrl(source)],
    tileSize: source.tileSize,
    minzoom: source.minimumZoom,
    maxzoom: source.maximumZoom,
  };
}

export function selectDefaultBaseSource(
  catalog: RockdevMapCatalog,
  online: boolean,
  point: [number, number] = [-8.98, 38.5],
): RockdevMapSource | undefined {
  const candidates = catalog.sources.filter((source) =>
    (isImageryRole(source.role) || source.role === "VECTOR_BASEMAP") &&
    (catalog.schemaVersion !== 4 || source.role === "VECTOR_BASEMAP" || ("mosaic" in source && source.mosaic)));
  const usable = online
    ? candidates.filter((source) => mapSourceCoversPoint(source, point))
    : candidates.filter((source) =>
      source.role === "VECTOR_BASEMAP" &&
      source.kind === "VECTOR_PMTILES" &&
      source.rights.offlineAllowed);
  return [...usable].sort((left, right) => {
    const leftImagery = isImageryRole(left.role) ? 1 : 0;
    const rightImagery = isImageryRole(right.role) ? 1 : 0;
    return (online ? rightImagery - leftImagery : 0) ||
      right.defaultPriority - left.defaultPriority ||
      left.sourceId.localeCompare(right.sourceId);
  })[0] ?? candidates.find((source) => source.role === "VECTOR_BASEMAP");
}

export function retainOrSelectBaseSource(
  catalog: RockdevMapCatalog,
  selectedSourceId: string | undefined,
  onlineAtCatalogLoad: boolean,
): string | undefined {
  const selected = catalog.sources.find((source) => source.sourceId === selectedSourceId);
  if (selected && (selected.role === "VECTOR_BASEMAP" || isImageryRole(selected.role))) {
    return selected.sourceId;
  }
  return selectDefaultBaseSource(catalog, onlineAtCatalogLoad)?.sourceId;
}
