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
  const selectedBase = catalog.sources.find((source) => source.sourceId === baseSourceId);
  if (selectedBase && isImageryRole(selectedBase.role)) {
    const vectorFallback = [...catalog.sources]
      .filter((source) => source.role === "VECTOR_BASEMAP" && source.kind === "VECTOR_PMTILES")
      .sort((left, right) =>
        right.defaultPriority - left.defaultPriority || left.sourceId.localeCompare(right.sourceId))[0];
    if (vectorFallback) requested.add(vectorFallback.sourceId);
  }
  if (includeDem) {
    for (const dem of catalog.sources.filter((source) => source.role === "LIDAR_DEM")) {
      requested.add(dem.sourceId);
    }
  }
  return catalog.sources.filter((source) => requested.has(source.sourceId));
}

export function compositeOnlineZoomRange(
  source: Extract<RockdevMapSource, { kind: "COMPOSITE_IMAGERY" }>,
): { minimumZoom: number; maximumZoom: number } {
  return {
    minimumZoom: Math.max(source.minimumZoom, source.online.minimumZoom),
    maximumZoom: Math.min(source.maximumZoom, source.online.maximumZoom),
  };
}

export function mapSourceCoversPoint(
  source: RockdevMapSource,
  point: [number, number],
  endpoint: "DEFAULT" | "ONLINE" | "OFFLINE" = "DEFAULT",
): boolean {
  const coverage = source.kind === "COMPOSITE_IMAGERY" && endpoint === "ONLINE"
    ? source.online.coverage
    : source.coverage;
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
    ? candidates.filter((source) => mapSourceCoversPoint(source, point, "ONLINE"))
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
