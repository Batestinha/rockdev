import {
  RockdevMapCatalogV1Schema,
  type RockdevGeoJsonArea,
  type RockdevMapCatalogV1,
  type RockdevMapSourceV1,
} from "@topomare/rockdev-contracts";
import { apiRequest } from "@topomare/rockdev-web-ui";

export async function loadMapCatalog(signal?: AbortSignal): Promise<RockdevMapCatalogV1> {
  const response = await apiRequest(
    "/v1/rockdev/map-catalog",
    signal ? { signal } : undefined,
  );
  if (!response.ok) throw new Error(`map catalog request failed (${response.status})`);
  return RockdevMapCatalogV1Schema.parse(await response.json());
}

export function mapSourceCoversPoint(
  source: RockdevMapSourceV1,
  point: [number, number],
): boolean {
  return areaPolygons(source.coverage).some((polygon) =>
    pointInRing(point, polygon[0] ?? []) &&
    polygon.slice(1).every((hole) => !pointInRing(point, hole)));
}

export function selectDefaultBaseSource(
  catalog: RockdevMapCatalogV1,
  online: boolean,
  point: [number, number] = [-8.98, 38.5],
): RockdevMapSourceV1 | undefined {
  const candidates = catalog.sources.filter((source) =>
    source.role === "SATELLITE_BASEMAP" || source.role === "VECTOR_BASEMAP");
  const usable = online
    ? candidates.filter((source) => mapSourceCoversPoint(source, point))
    : candidates.filter((source) =>
      source.role === "VECTOR_BASEMAP" &&
      source.kind === "VECTOR_PMTILES" &&
      source.rights.offlineAllowed);
  return [...usable].sort((left, right) => {
    const leftSatellite = left.role === "SATELLITE_BASEMAP" ? 1 : 0;
    const rightSatellite = right.role === "SATELLITE_BASEMAP" ? 1 : 0;
    return (online ? rightSatellite - leftSatellite : 0) ||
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
