import {
  RockdevMapCatalogSchema,
  type RockdevGeoJsonArea,
  type RockdevMapCatalog,
  type RockdevMapSource,
} from "@topomare/rockdev-contracts";
import { apiRequest } from "@topomare/rockdev-web-ui";

export async function loadMapCatalog(signal?: AbortSignal): Promise<RockdevMapCatalog> {
  const response = await apiRequest(
    "/v1/rockdev/map-catalog",
    signal ? { signal } : undefined,
  );
  if (!response.ok) throw new Error(`map catalog request failed (${response.status})`);
  return RockdevMapCatalogSchema.parse(await response.json());
}

export function isImageryRole(role: RockdevMapSource["role"]): boolean {
  return role === "SATELLITE_BASEMAP" || role === "IMAGERY_BASEMAP";
}

export function mapStyleSources(
  catalog: RockdevMapCatalog,
  baseSourceId: string | undefined,
  overlaySourceIds: string[],
  includeDem: boolean,
): RockdevMapSource[] {
  const requested = new Set([baseSourceId, ...overlaySourceIds].filter(Boolean));
  if (includeDem) {
    for (const dem of catalog.sources.filter((source) => source.role === "LIDAR_DEM")) {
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

export function imageryAvailabilityNotice(
  source: RockdevMapSource | undefined,
  viewport: { west: number; south: number; east: number; north: number; zoom: number } | undefined,
  availableMinimumZoom = source?.minimumZoom,
  availableBounds?: { west: number; south: number; east: number; north: number },
): string | undefined {
  if (!source || !isImageryRole(source.role) || !viewport) return undefined;
  if (availableMinimumZoom !== undefined && viewport.zoom < availableMinimumZoom) {
    return `Ortofotos are available from zoom ${availableMinimumZoom}. Vector remains off.`;
  }
  const center: [number, number] = [
    (viewport.west + viewport.east) / 2,
    (viewport.south + viewport.north) / 2,
  ];
  const withinAvailableBounds = !availableBounds || (
    center[0] >= availableBounds.west && center[0] <= availableBounds.east &&
    center[1] >= availableBounds.south && center[1] <= availableBounds.north
  );
  if (!withinAvailableBounds || !mapSourceCoversPoint(source, center)) {
    return "Ortofotos are unavailable at this position. Vector remains off.";
  }
  return undefined;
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

export function mapSourceCoversPoint(
  source: RockdevMapSource,
  point: [number, number],
  _endpoint: "DEFAULT" | "ONLINE" | "OFFLINE" = "DEFAULT",
): boolean {
  // Composite imagery is rendered from its reviewed hosted archive in both
  // connected and offline-capable paths. The nested WMS coverage is retained
  // only as provenance/backward-compatible metadata.
  const coverage = source.coverage;
  return areaPolygons(coverage).some((polygon) =>
    pointInRing(point, polygon[0] ?? []) &&
    polygon.slice(1).every((hole) => !pointInRing(point, hole)));
}

export function mapAreaCoversPoint(
  area: RockdevGeoJsonArea,
  point: [number, number],
): boolean {
  return areaPolygons(area).some((polygon) =>
    pointInRing(point, polygon[0] ?? []) &&
    polygon.slice(1).every((hole) => !pointInRing(point, hole)));
}

export function selectDefaultBaseSource(
  catalog: RockdevMapCatalog,
  online: boolean,
  point: [number, number] = [-8.98, 38.5],
): RockdevMapSource | undefined {
  const candidates = catalog.sources.filter((source) =>
    isImageryRole(source.role) || source.role === "VECTOR_BASEMAP");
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

type PolygonCoordinates = [number, number][][];

function areaPolygons(area: RockdevGeoJsonArea): PolygonCoordinates[] {
  return area.type === "Polygon" ? [area.coordinates] : area.coordinates;
}

function pointInRing(point: [number, number], ring: [number, number][]): boolean {
  let inside = false;
  for (let current = 0, previous = ring.length - 1; current < ring.length; previous = current++) {
    const [currentX, currentY] = ring[current]!;
    const [previousX, previousY] = ring[previous]!;
    if (
      (currentY > point[1]) !== (previousY > point[1]) &&
      point[0] < (previousX - currentX) * (point[1] - currentY) /
        (previousY - currentY) + currentX
    ) inside = !inside;
  }
  return inside;
}
