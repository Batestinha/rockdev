import type {RockdevMapCatalog,RockdevMapSource} from '@topomare/rockdev-contracts';
import type {RockdevPlaceV4} from './current-places.js';

export const DEFAULT_TERRAIN_ENABLED = false;
export const DETECTOR_CANDIDATE_HIT_LAYER_IDS = [
  "rockdev-detector-candidates",
  "rockdev-detector-candidate-halo",
  "rockdev-detector-area-selected-fill",
] as const;
/** Single search areas; their clusters are separate (discovery-group-images.ts). */
export const SEARCH_AREA_HIT_LAYER_IDS = [
  "rockdev-search-areas",
  "rockdev-search-area-halo",
] as const;
export const PLACE_HIT_LAYER_IDS = [
  "rockdev-places",
] as const;

export function isValidDraftMarkerCoordinate(
  coordinate: readonly [number, number],
): boolean {
  const [longitude, latitude] = coordinate;
  return Number.isFinite(longitude) && Number.isFinite(latitude) &&
    longitude >= -180 && longitude <= 180 && latitude >= -90 && latitude <= 90;
}

export interface MapStyleReadyTarget {
  once(event: "style.load", listener: () => void): unknown;
  isStyleLoaded(): boolean | void;
}

export function initializeWhenMapStyleReady(
  target: MapStyleReadyTarget,
  initialize: () => void,
  enqueue: (callback: () => void) => void = queueMicrotask,
): void {
  let initialized = false;
  const initializeOnce = () => {
    if (initialized) return;
    initialize();
    initialized = true;
  };

  target.once("style.load", initializeOnce);
  if (target.isStyleLoaded()) enqueue(initializeOnce);
}

export function siteMapContainerClassName(picking: boolean): string {
  return `maplibregl-map site-map${picking ? " site-map--picking" : ""}`;
}

export type MapLayerVisibility = "visible" | "none";

export function baseLayerPrefix(sourceId: string): string {
  return `rockdev-base:${sourceId}:`;
}

export function overlayLayerPrefix(sourceId: string): string {
  return `rockdev-overlay:${sourceId}:`;
}

export function baseLayerIds(source: RockdevMapSource): string[] {
  const prefix = baseLayerPrefix(source.sourceId);
  if (source.kind !== "VECTOR_PMTILES") {
    return (source.role === "SATELLITE_BASEMAP" || source.role === "IMAGERY_BASEMAP") && !usesVectorFallback(source)
      ? [`${prefix}raster`, `${prefix}coverage-mask`]
      : [`${prefix}raster`];
  }
  if (source.sourceLayer) return [`${prefix}generic`];
  return source.vectorSchema === "PROTOMAPS"
    ? ["earth", "landcover", "landuse", "water", "water-lines", "buildings", "boundaries", "roads"]
      .map((name) => `${prefix}${name}`)
    : ["landcover", "landuse", "park", "water", "waterway", "buildings", "boundaries", "roads"]
      .map((name) => `${prefix}${name}`);
}

export function usesVectorFallback(source:RockdevMapSource):boolean {
  return source.kind==='XYZ_RASTER'&&source.role==='IMAGERY_BASEMAP';
}
export function visibleBaseSourceIds(catalog:RockdevMapCatalog,selectedId:string|undefined):Set<string> {
  const defaultId=catalog.sources.find(source=>source.role==='VECTOR_BASEMAP')?.sourceId;
  const ids=new Set(selectedId?[selectedId]:defaultId?[defaultId]:[]);
  const selected=catalog.sources.find(source=>source.sourceId===selectedId);
  if(selected&&(usesVectorFallback(selected)||'outdoorContract' in selected)) {
    const vector=catalog.sources.find(source=>source.role==='VECTOR_BASEMAP'&&!('outdoorContract' in source));
    if(vector)ids.add(vector.sourceId);
  }
  return ids;
}

export function overlayLayerIds(source: RockdevMapSource): string[] {
  const prefix = overlayLayerPrefix(source.sourceId);
  if (source.role === "LIDAR_SLOPE") return [`${prefix}slope`];
  if (source.role === "LIDAR_CONTOURS") return [`${prefix}contours`, `${prefix}contour-labels`];
  if (source.role === "GEOLOGY_OVERLAY") return [`${prefix}geology`];
  if (source.role === "TRAIL_OVERLAY") {
    return [`${prefix}casing`, `${prefix}trails`, `${prefix}labels`];
  }
  return [];
}

export function mapSelectionVisibilityOperations(
  catalog: RockdevMapCatalog,
  baseSourceId: string | undefined,
  overlaySourceIds: readonly string[],
): Array<{ layerId: string; visibility: MapLayerVisibility }> {
  const operations: Array<{ layerId: string; visibility: MapLayerVisibility }> = [];
  const selectedOverlays = new Set(overlaySourceIds);
  for (const source of catalog.sources) {
    if (source.role !== "VECTOR_BASEMAP" &&
        source.role !== "SATELLITE_BASEMAP" && source.role !== "IMAGERY_BASEMAP") continue;
    for (const layerId of baseLayerIds(source)) operations.push({ layerId, visibility: "none" });
  }
  for(const selected of catalog.sources.filter(source=>visibleBaseSourceIds(catalog,baseSourceId).has(source.sourceId))) {
  if (selected.role === "VECTOR_BASEMAP" ||
      selected.role === "SATELLITE_BASEMAP" || selected.role === "IMAGERY_BASEMAP") {
    for (const layerId of baseLayerIds(selected)) operations.push({ layerId, visibility: "visible" });
  }
  }
  for (const source of catalog.sources) {
    if (source.role !== "LIDAR_SLOPE" && source.role !== "LIDAR_CONTOURS" &&
        source.role !== "TRAIL_OVERLAY" && source.role !== "GEOLOGY_OVERLAY") continue;
    for (const layerId of overlayLayerIds(source)) {
      operations.push({
        layerId,
        visibility: selectedOverlays.has(source.sourceId) ? "visible" : "none",
      });
    }
  }
  return operations;
}

export function siteMapStyleIdentity(
  catalogVersion: string | undefined,
): string {
  return catalogVersion ?? "";
}

export function mapSelectionNeedsCenter(
  lastCenteredItemId: string | undefined,
  selectedItemId: string | undefined,
): boolean {
  return selectedItemId !== undefined && selectedItemId !== lastCenteredItemId;
}

export function mapItemSelectionCoordinate(
  places: readonly RockdevPlaceV4[],
  selectedItemId: string,
): [number, number] | undefined {
  const place = places?.find((candidate) => candidate.placeId === selectedItemId);
  if (place) {
    return place.kind === "BOULDER"
      ? place.location?.coordinates
      : place.labelPoint?.coordinates;
  }
  return undefined;
}

export function initialMapCollectionNeedsFrame(
  collectionFramed: boolean,
  selectedItemId: string | undefined,
  itemCount: number,
): boolean {
  return !collectionFramed && selectedItemId === undefined && itemCount > 0;
}

export interface MapViewportSnapshot {
  west: number;
  south: number;
  east: number;
  north: number;
  zoom: number;
}

export type CandidateQueryBounds={west:number;south:number;east:number;north:number;footprints:boolean};
/** The map read refuses larger viewports; DiscoveryMapQuerySchema bounds the area of what it accepts. */
export const CANDIDATE_VIEWPORT_MAX_SPAN_DEGREES=5;
export const CANDIDATE_QUERY_MAX_AREA_SQUARE_DEGREES=25;
export function candidateViewportRefused(viewport:{west:number;south:number;east:number;north:number}){
  return viewport.east-viewport.west>CANDIDATE_VIEWPORT_MAX_SPAN_DEGREES||viewport.north-viewport.south>CANDIDATE_VIEWPORT_MAX_SPAN_DEGREES;
}
/** Candidate reads cover a margin around the viewport, so panning inside it reuses the markers already
 * on the map. A truncated read is only a sample of its bounds, so it is not reused and gets no margin.
 * The margin shrinks as the viewport nears the area the server accepts, so a read is never refused for it. */
export function candidateQueryBounds(viewport:{west:number;south:number;east:number;north:number},previous:CandidateQueryBounds|undefined,previousTruncated:boolean,footprintMaximumSpan:number):CandidateQueryBounds{
  const footprints=viewport.east-viewport.west<=footprintMaximumSpan;
  if(previous&&!previousTruncated&&previous.footprints===footprints&&viewport.west>=previous.west&&viewport.east<=previous.east&&viewport.south>=previous.south&&viewport.north<=previous.north)return previous;
  const width=viewport.east-viewport.west,height=viewport.north-viewport.south;
  const fit=Math.sqrt(CANDIDATE_QUERY_MAX_AREA_SQUARE_DEGREES*.999/Math.max(width*height,1e-12));
  const margin=previousTruncated?0:Math.max(0,Math.min(.25,(fit-1)/2)),dx=width*margin,dy=height*margin;
  return {west:Math.max(-180,viewport.west-dx),east:Math.min(180,viewport.east+dx),south:Math.max(-85.0511,viewport.south-dy),north:Math.min(85.0511,viewport.north+dy),footprints};
}

export function mapViewportNeedsUpdate(
  current: (MapViewportSnapshot & {sectorOpeningZooms?:Readonly<Record<string,number>>;containerScreen?:{width:number;height:number;bearing?:number|undefined}|undefined}) | undefined,
  next: MapViewportSnapshot & {sectorOpeningZooms?:Readonly<Record<string,number>>;containerScreen?:{width:number;height:number;bearing?:number|undefined}|undefined},
): boolean {
  if (!current) return true;
  const coordinateTolerance = 1e-7;
  const zoomTolerance = 1e-4;
  return Math.abs(current.west - next.west) > coordinateTolerance ||
    Math.abs(current.south - next.south) > coordinateTolerance ||
    Math.abs(current.east - next.east) > coordinateTolerance ||
    Math.abs(current.north - next.north) > coordinateTolerance ||
    Math.abs(current.zoom - next.zoom) > zoomTolerance ||
    JSON.stringify(current.sectorOpeningZooms)!==JSON.stringify(next.sectorOpeningZooms)||JSON.stringify(current.containerScreen)!==JSON.stringify(next.containerScreen);
}

export function terrainConfigurationNeedsApply(
  current: { source: string; exaggeration?: number } | null | undefined,
  desiredSource: string | undefined,
  desiredExaggeration = 1,
): boolean {
  if (!desiredSource) return current !== null && current !== undefined;
  return current?.source !== desiredSource ||
    (current.exaggeration ?? 1) !== desiredExaggeration;
}
