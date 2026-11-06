import {
  SEARCH_AREA_CIRCLE_AREA_RATIO_MAX,
  SEARCH_AREA_CIRCLE_AREA_RATIO_MIN,
  SEARCH_AREA_CIRCLE_SPAN_RATIO,
  SEARCH_AREA_RADIUS_MAX_METRES,
  SEARCH_AREA_RADIUS_MIN_METRES,
} from "@topomare/rockdev-contracts";
import type { MapContainerFootprint } from "./map-hierarchy-context.js";
import type { ContainerPlace } from "./place-map-hierarchy.js";

const EARTH_RADIUS_METRES = 6_371_008.8;

function distanceMetres(left: [number, number], right: [number, number]): number {
  const radians = (value: number) => value * Math.PI / 180;
  const latitude = radians((left[1] + right[1]) / 2);
  return Math.hypot(
    radians(right[0] - left[0]) * Math.cos(latitude),
    radians(right[1] - left[1]),
  ) * EARTH_RADIUS_METRES;
}

/** Closed ring around a point. The same circle the server stores with ST_Buffer. */
export function searchAreaRadiusRing(center: [number, number], radiusMetres: number): [number, number][] {
  if (!Number.isFinite(radiusMetres) || radiusMetres < SEARCH_AREA_RADIUS_MIN_METRES || radiusMetres > SEARCH_AREA_RADIUS_MAX_METRES) {
    throw new Error("Choose a radius from 5 to 500 metres.");
  }
  const latitude = center[1] * Math.PI / 180;
  const angular = radiusMetres / EARTH_RADIUS_METRES;
  const ring: [number, number][] = [];
  for (let step = 0; step <= 48; step += 1) {
    const bearing = step / 48 * 2 * Math.PI;
    const lat = Math.asin(Math.sin(latitude) * Math.cos(angular) + Math.cos(latitude) * Math.sin(angular) * Math.cos(bearing));
    const lon = center[0] * Math.PI / 180 + Math.atan2(
      Math.sin(bearing) * Math.sin(angular) * Math.cos(latitude),
      Math.cos(angular) - Math.sin(latitude) * Math.sin(lat),
    );
    ring.push([lon * 180 / Math.PI, lat * 180 / Math.PI]);
  }
  ring[48] = [...ring[0]!];
  return ring;
}

function ringAreaSquareMetres(ring: readonly [number, number][]): number {
  const origin = ring[0]![1] * Math.PI / 180;
  const metres = (point: [number, number]) => [
    point[0] * Math.PI / 180 * Math.cos(origin) * EARTH_RADIUS_METRES,
    point[1] * Math.PI / 180 * EARTH_RADIUS_METRES,
  ] as const;
  let sum = 0;
  for (let index = 0; index < ring.length - 1; index += 1) {
    const start = metres(ring[index]!), end = metres(ring[index + 1]!);
    sum += start[0] * end[1] - end[0] * start[1];
  }
  return Math.abs(sum) / 2;
}

/**
 * Radius of a point-buffered search area, in whole metres.
 * Mapped polygons, including squares whose corners are equidistant, return undefined.
 */
export function searchAreaCircleRadiusMetres(
  center: [number, number],
  footprint: { type?: 'Polygon'; coordinates: readonly (readonly [number, number][])[] } |
    {type:'MultiPolygon';coordinates:readonly (readonly (readonly [number,number][])[])[]},
): number | undefined {
  if(footprint.type==='MultiPolygon')return undefined;
  if (footprint.coordinates.length !== 1) return undefined;
  const ring = footprint.coordinates[0]!;
  const open = ring.length > 1 && ring[0]![0] === ring.at(-1)![0] && ring[0]![1] === ring.at(-1)![1]
    ? ring.slice(0, -1) : [...ring];
  if (open.length < 8) return undefined;
  const distances = open.map(point => distanceMetres(center, point));
  const minMetres = Math.min(...distances);
  const maxMetres = Math.max(...distances);
  if (!(minMetres > 0) || maxMetres / minMetres > SEARCH_AREA_CIRCLE_SPAN_RATIO) return undefined;
  const radius = (minMetres + maxMetres) / 2;
  const area = ringAreaSquareMetres(ring);
  const expected = Math.PI * radius * radius;
  if (area < expected * SEARCH_AREA_CIRCLE_AREA_RATIO_MIN || area > expected * SEARCH_AREA_CIRCLE_AREA_RATIO_MAX) return undefined;
  const rounded = Math.round(radius);
  return rounded >= SEARCH_AREA_RADIUS_MIN_METRES && rounded <= SEARCH_AREA_RADIUS_MAX_METRES ? rounded : undefined;
}

export function searchAreaDraftFootprint(center: [number, number], radiusMetres: number): MapContainerFootprint {
  return {
    active: true,
    interactive: false,
    place: {
      placeId: "draft-search-area-radius",
      kind: "SEARCH_AREA",
      name: "Scouting area",
      labelPoint: { type: "Point", coordinates: center },
      footprint: { type: "Polygon", coordinates: [searchAreaRadiusRing(center, radiusMetres)] },
    } as ContainerPlace,
  };
}
