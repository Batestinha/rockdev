import type { RockdevGeoJsonArea, RockdevCoverageV4 } from "./rockdev-map.js";

export type GeographicBounds = [west: number, south: number, east: number, north: number];
export function tileBounds(z: number, x: number, y: number): GeographicBounds {
  if (![z,x,y].every(Number.isInteger) || z < 0 || z > 24 || x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) {
    throw new Error("invalid tile coordinates");
  }
  const latitude = (row: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * row / 2 ** z))) * 180 / Math.PI;
  return [x / 2 ** z * 360 - 180, latitude(y + 1), (x + 1) / 2 ** z * 360 - 180, latitude(y)];
}
export function polygonBounds(area: RockdevGeoJsonArea): GeographicBounds[] {
  return (area.type === "Polygon" ? [area.coordinates] : area.coordinates).map(polygon => {
    const ring = polygon[0]!;
    let west=180, south=90, east=-180, north=-90;
    for (const [x,y] of ring) { west=Math.min(west,x); east=Math.max(east,x); south=Math.min(south,y); north=Math.max(north,y); }
    return [west,south,east,north];
  });
}
export function boundsIntersect(a: GeographicBounds, b: GeographicBounds): boolean {
  return a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
}
/** Acquisition quality, not publication time or an upscaled output tile's size.
 * Residency breaks equivalent-quality ties; it never outranks better imagery. */
export const ORTHOPHOTO_SELECTION_POLICY = "resolution-first-v1" as const;
export type OrthophotoQuality = {
  resolutionMetres:number|null;
  acquiredAt:string|null;
  sourceId:string;
  local?:boolean;
};
export function compareOrthophotoQuality(a:OrthophotoQuality,b:OrthophotoQuality):number {
  const resolution=(a.resolutionMetres??Infinity)-(b.resolutionMetres??Infinity);
  return (Number.isNaN(resolution)?0:resolution) ||
    (b.acquiredAt??"").localeCompare(a.acquiredAt??"") || Number(!!b.local)-Number(!!a.local) ||
    a.sourceId.localeCompare(b.sourceId);
}
export function coverageAtTile(sources: readonly RockdevCoverageV4[], z: number, x: number, y: number): RockdevCoverageV4[] {
  const bounds=tileBounds(z,x,y);
  return sources.filter(source => source.product === "ORTHOPHOTO" && source.state === "READY" &&
    source.minimumZoom <= z && source.maximumZoom >= z && polygonBounds(source.coverage).some(b => boundsIntersect(b,bounds)))
    .sort(compareOrthophotoQuality);
}
export function areaContains(area: RockdevGeoJsonArea, point: [number,number]): boolean {
  const inRing=(ring: [number,number][]) => {
    let inside=false;
    for (let i=0,j=ring.length-1;i<ring.length;j=i++) {
      const a=ring[i]!, b=ring[j]!;
      if ((a[1]>point[1]) !== (b[1]>point[1]) && point[0] < (b[0]-a[0])*(point[1]-a[1])/(b[1]-a[1])+a[0]) inside=!inside;
    }
    return inside;
  };
  return (area.type === "Polygon" ? [area.coordinates] : area.coordinates).some(p => inRing(p[0]!) && p.slice(1).every(h => !inRing(h)));
}
export function rectangle(bounds: GeographicBounds): RockdevGeoJsonArea {
  const [w,s,e,n]=bounds;
  return { type:"Polygon", coordinates:[[[w,s],[e,s],[e,n],[w,n],[w,s]]] };
}

// Half-open metric cells have one owner, including negative coordinates.
export function detectorCell(easting: number, northing: number, epsg: number): { key:string; column:number; row:number; bounds:GeographicBounds } {
  if (![easting,northing,epsg].every(Number.isFinite) || !Number.isInteger(epsg) || epsg<1000 || epsg>999999) throw new Error("invalid metric position");
  const column=Math.floor(easting/2000), row=Math.floor(northing/2000);
  return {key:`epsg-${epsg}:${column}:${row}`,column,row,bounds:[column*2000,row*2000,(column+1)*2000,(row+1)*2000]};
}
export function detectorHalo(maximumTraceMetres: number, corridorHalfWidthMetres: number, landingPatchRadiusMetres: number, resolutionMetres: number): number {
  const values=[maximumTraceMetres,corridorHalfWidthMetres,landingPatchRadiusMetres,resolutionMetres];
  if (!values.every(n=>Number.isFinite(n)&&n>0)) throw new Error("invalid detector neighborhood");
  return Math.ceil((maximumTraceMetres + corridorHalfWidthMetres + landingPatchRadiusMetres + 2*resolutionMetres)/resolutionMetres)*resolutionMetres;
}
