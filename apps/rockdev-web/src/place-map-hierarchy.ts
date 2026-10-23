import {type RockdevPlaceV4} from '@topomare/rockdev-contracts';
import {MAP_PLACE_EXPANSION_ZOOMS} from '@topomare/rockexplorer/map/hierarchy';

export type ContainerPlace = Extract<RockdevPlaceV4, { kind: "REGION" | "AREA" | "SECTOR" | "SEARCH_AREA" }>;

export function placeMarkerPoint(place: RockdevPlaceV4): GeoJSON.Point | null {
  return place.kind === "BOULDER" ? place.location : place.labelPoint;
}

/** Pick one visible hierarchy tier per branch before spatial clustering. */
export function visiblePlaceRepresentatives(
  places: readonly RockdevPlaceV4[], zoom: number,
): RockdevPlaceV4[] {
  const byId = new Map(places.map(place => [place.placeId, place]));
  const children = new Map<string, RockdevPlaceV4[]>();
  const roots: RockdevPlaceV4[] = [];
  for (const place of places) {
    if (place.parentPlaceId && byId.has(place.parentPlaceId)) {
      const siblings = children.get(place.parentPlaceId) ?? [];
      siblings.push(place);
      children.set(place.parentPlaceId, siblings);
    } else roots.push(place);
  }
  const visible: RockdevPlaceV4[] = [];
  const visited = new Set<string>();
  const visit = (place: RockdevPlaceV4) => {
    if (visited.has(place.placeId)) return;
    visited.add(place.placeId);
    const renderableChildren = (children.get(place.placeId) ?? []).filter(child => placeMarkerPoint(child));
    if (renderableChildren.length &&
        (place.kind !== "BOULDER" && zoom >= place.revealChildrenAtZoom || !placeMarkerPoint(place))) {
      for (const child of renderableChildren) visit(child);
    } else if (placeMarkerPoint(place)) visible.push(place);
  };
  for (const root of roots) visit(root);
  return visible;
}

/** Search areas include 25 m circles. The container reveal zoom leaves those a few pixels wide. */
export function containerExploreMaximumZoom(kind: keyof typeof MAP_PLACE_EXPANSION_ZOOMS): number {
  if (kind === "SEARCH_AREA") return 18;
  return Math.min(18, MAP_PLACE_EXPANSION_ZOOMS[kind] + 2);
}

export function placeFootprintBounds(place: ContainerPlace): [[number, number], [number, number]] {
  const ring = place.footprint?.coordinates[0];
  if (!ring?.length) throw new Error("Selected place footprint has no exterior ring");
  const longitudes = ring.map(point => point[0]);
  const latitudes = ring.map(point => point[1]);
  return [[Math.min(...longitudes), Math.min(...latitudes)],
    [Math.max(...longitudes), Math.max(...latitudes)]];
}
