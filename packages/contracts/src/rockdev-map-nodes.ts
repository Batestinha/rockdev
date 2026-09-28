import { z } from "zod";
import { RockdevPlaceKindSchema, RockdevPlaceV5Schema, type RockdevPlaceV4 } from "./rockdev-places.js";

export const ROCKDEV_MAP_NODES_V1_CONTRACT = "topomare.rockdev.map-nodes.v1" as const;
const CoordinateSchema = z.tuple([z.number().finite(), z.number().finite()]);
const BoundsSchema = z.tuple([CoordinateSchema, CoordinateSchema]);
export const MapNodeChildSummaryV1Schema = z.object({
  key: z.string().min(1), placeId: z.string().uuid(), name: z.string(), kind: RockdevPlaceKindSchema,
  point: CoordinateSchema, underlyingPlaceCount: z.number().int().positive(),
}).strict();
const MapNodeCommon = {
  key: z.string().min(1), point: CoordinateSchema, bounds: BoundsSchema,
  immediateMemberCount: z.number().int().positive(), underlyingPlaceCount: z.number().int().positive(),
  children: z.array(MapNodeChildSummaryV1Schema), nextExpansionZoom: z.number().int().min(0).max(22).nullable(),
};
export const MapNodeV1Schema = z.discriminatedUnion("kind", [
  z.object({ ...MapNodeCommon, kind: z.literal("PLACE"), placeId: z.string().uuid() }).strict(),
  z.object({ ...MapNodeCommon, kind: z.literal("COUNT_GROUP") }).strict(),
]);
export type MapNodeV1 = z.infer<typeof MapNodeV1Schema>;
export const MapNodeViewportV1Schema = z.object({
  schemaVersion: z.literal(1), contract: z.literal(ROCKDEV_MAP_NODES_V1_CONTRACT),
  nodes: z.array(MapNodeV1Schema), places: z.array(RockdevPlaceV5Schema).max(5_000), truncated: z.boolean(),
}).strict();

export const MAP_PARENT_FOOTPRINT_PIXELS = 144;
export const MAP_NODE_COLLISION_PIXELS = 44;
export const MAP_HIERARCHY_LEVEL_ZOOM_GAP = 1;
const MAX_ZOOM = 22;
type Point = [number, number];
export type MapNodeViewportBoundsV1={west:number;south:number;east:number;north:number};
type Representative = { place: RockdevPlaceV4; point: Point; descendants: number };

function mercator(point: Point, zoom: number): Point {
  const latitude = Math.max(-85.051129, Math.min(85.051129, point[1]));
  const scale = 512 * 2 ** zoom;
  const radians = latitude * Math.PI / 180;
  return [(point[0] + 180) / 360 * scale,
    (1 - Math.log(Math.tan(radians) + 1 / Math.cos(radians)) / Math.PI) / 2 * scale];
}

function markerPoint(place: RockdevPlaceV4): Point | null {
  const point = place.kind === "BOULDER" ? place.location : place.labelPoint;
  return point ? point.coordinates as Point : null;
}

function footprintPixels(place: RockdevPlaceV4, zoom: number): number {
  if (place.kind === "BOULDER") return 0;
  const projected = place.footprint?.coordinates[0]?.map(point => mercator(point as Point, zoom)) ?? [];
  if (!projected.length) return 0;
  return Math.max(Math.max(...projected.map(point => point[0])) - Math.min(...projected.map(point => point[0])),
    Math.max(...projected.map(point => point[1])) - Math.min(...projected.map(point => point[1])));
}

function representatives(places: readonly RockdevPlaceV4[], zoom: number): Representative[] {
  const byId = new Map(places.map(place => [place.placeId, place]));
  const children = new Map<string, RockdevPlaceV4[]>();
  for (const place of places) if (place.parentPlaceId && byId.has(place.parentPlaceId)) {
    const values = children.get(place.parentPlaceId) ?? [];
    values.push(place); children.set(place.parentPlaceId, values);
  }
  const count = (place: RockdevPlaceV4, visited = new Set<string>()): number => {
    if (visited.has(place.placeId)) return 0;
    visited.add(place.placeId);
    return 1 + (children.get(place.placeId) ?? []).reduce((sum, child) => sum + count(child, visited), 0);
  };
  const result: Representative[] = [];
  const visited = new Set<string>();
  const childSpreadPixels = (point:Point,descendants:readonly RockdevPlaceV4[]) => {
    const projected=[mercator(point,0),...descendants.flatMap(child=>{
      const childPoint=markerPoint(child);
      return childPoint?[mercator(childPoint,0)]:[];
    })];
    const xs=projected.map(value=>value[0]),ys=projected.map(value=>value[1]);
    return Math.hypot(Math.max(...xs)-Math.min(...xs),Math.max(...ys)-Math.min(...ys));
  };
  const expansionZooms = new Map<string, number>();
  const measuring = new Set<string>();
  const expansionZoom = (place: RockdevPlaceV4): number => {
    const known = expansionZooms.get(place.placeId);
    if (known !== undefined) return known;
    if (measuring.has(place.placeId)) return Infinity;
    measuring.add(place.placeId);
    const descendants = children.get(place.placeId) ?? [];
    const point = markerPoint(place);
    let threshold = Infinity;
    if (descendants.length) {
      threshold = point ? Math.min(
        Math.log2(MAP_PARENT_FOOTPRINT_PIXELS / footprintPixels(place, 0)),
        Math.log2(MAP_NODE_COLLISION_PIXELS / childSpreadPixels(point, descendants)),
      ) : -Infinity;
      // Equal footprints and a widely separated child branch must not erase
      // intermediate containers. Reveal the parent early enough to leave each
      // renderable child one zoom level before that child's own expansion.
      for (const child of descendants) if (markerPoint(child)) {
        threshold = Math.min(threshold, expansionZoom(child) - MAP_HIERARCHY_LEVEL_ZOOM_GAP);
      }
    }
    measuring.delete(place.placeId);
    expansionZooms.set(place.placeId, threshold);
    return threshold;
  };
  const visit = (place: RockdevPlaceV4) => {
    if (visited.has(place.placeId)) return;
    visited.add(place.placeId);
    const descendants = children.get(place.placeId) ?? [];
    const point = markerPoint(place);
    if (descendants.length && zoom >= expansionZoom(place)) {
      for (const child of descendants) visit(child);
    } else if (point) result.push({ place, point, descendants: count(place) });
  };
  for (const place of places) if (!place.parentPlaceId || !byId.has(place.parentPlaceId)) visit(place);
  return result;
}

function groupAtZoom(places: readonly RockdevPlaceV4[], zoom: number): MapNodeV1[] {
  const entries = representatives(places, zoom);
  const parent = entries.map((_, index) => index);
  const find = (index: number): number => parent[index] === index ? index : (parent[index] = find(parent[index]!));
  // Every pair inside one cell is closer than the collision radius. Treating
  // it as one component avoids quadratic comparisons in a dense Boulder area.
  const cellSize=MAP_NODE_COLLISION_PIXELS/1.415;
  type Cell={x:number;y:number;indices:number[];minX:number;maxX:number;minY:number;maxY:number};
  const grid = new Map<string,Cell>();
  const projected = entries.map(entry => mercator(entry.point, zoom));
  for (let index = 0; index < entries.length; index++) {
    const point = projected[index]!;
    const x = Math.floor(point[0] / cellSize), y = Math.floor(point[1] / cellSize);
    const key=`${x}:${y}`,cell=grid.get(key);
    if(cell){parent[index]=find(cell.indices[0]!);cell.indices.push(index);
      cell.minX=Math.min(cell.minX,point[0]);cell.maxX=Math.max(cell.maxX,point[0]);
      cell.minY=Math.min(cell.minY,point[1]);cell.maxY=Math.max(cell.maxY,point[1]);}
    else grid.set(key,{x,y,indices:[index],minX:point[0],maxX:point[0],minY:point[1],maxY:point[1]});
  }
  const radiusSquared=MAP_NODE_COLLISION_PIXELS**2;
  for(const cell of grid.values())for(let dx=0;dx<=2;dx++)for(let dy=-2;dy<=2;dy++){
    if(dx===0&&dy<=0)continue;
    const other=grid.get(`${cell.x+dx}:${cell.y+dy}`);
    if(!other||find(cell.indices[0]!)===find(other.indices[0]!))continue;
    const gapX=Math.max(0,cell.minX-other.maxX,other.minX-cell.maxX);
    const gapY=Math.max(0,cell.minY-other.maxY,other.minY-cell.maxY);
    if(gapX*gapX+gapY*gapY>=radiusSquared)continue;
    let joined=false;
    for(const left of cell.indices){
      const point=projected[left]!;
      for(const right of other.indices){
        const candidate=projected[right]!;
        const deltaX=point[0]-candidate[0],deltaY=point[1]-candidate[1];
        if(deltaX*deltaX+deltaY*deltaY<radiusSquared){
          parent[find(right)]=find(left);joined=true;break;
        }
      }
      if(joined)break;
    }
  }
  const groups = new Map<number, Representative[]>();
  for (let index = 0; index < entries.length; index++) {
    const root = find(index), values = groups.get(root) ?? [];
    values.push(entries[index]!); groups.set(root, values);
  }
  return [...groups.values()].map(members => {
    members.sort((left, right) => left.place.placeId.localeCompare(right.place.placeId));
    const west = Math.min(...members.map(member => member.point[0]));
    const south = Math.min(...members.map(member => member.point[1]));
    const east = Math.max(...members.map(member => member.point[0]));
    const north = Math.max(...members.map(member => member.point[1]));
    const children = members.map(member => ({ key: `place:${member.place.placeId}`, placeId: member.place.placeId,
      name: member.place.name, kind: member.place.kind, point: member.point,
      underlyingPlaceCount: member.descendants }));
    const common = { point: [(west + east) / 2, (south + north) / 2] as Point,
      bounds: [[west, south], [east, north]] as [Point, Point],
      immediateMemberCount: members.length, underlyingPlaceCount: members.reduce((sum, member) => sum + member.descendants, 0),
      children, nextExpansionZoom: null };
    if (members.length === 1) return { ...common, kind: "PLACE" as const,
      key: `place:${members[0]!.place.placeId}`, placeId: members[0]!.place.placeId };
    // UUIDs are fixed width; the sorted membership string is collision free and stable across viewport pans.
    return { ...common, kind: "COUNT_GROUP" as const,
      key: `group:${members.map(member => member.place.placeId).join(":")}` };
  }).sort((left, right) => left.key.localeCompare(right.key));
}

/** Identical connected, saved, 2D and 3D grouping; inputs must already have active filters applied. */
export function buildMapNodesV1(places: readonly RockdevPlaceV4[], zoom: number,
  viewport?:MapNodeViewportBoundsV1): MapNodeV1[] {
  const eligible=viewport?places.filter(place=>{
    const point=markerPoint(place);
    return !!point&&point[0]>=viewport.west&&point[0]<=viewport.east&&
      point[1]>=viewport.south&&point[1]<=viewport.north;
  }):places;
  const level = Math.max(0, Math.min(MAX_ZOOM, zoom));
  const nodes = groupAtZoom(eligible, level);
  const unresolved = new Map(nodes.filter(node=>!(node.kind==="COUNT_GROUP"&&
    node.children.every(child=>child.kind==="BOULDER"&&child.point[0]===node.children[0]?.point[0]&&
      child.point[1]===node.children[0]?.point[1]))).map(node => [node.key, node]));
  for (let next = Math.floor(level) + 1; next <= MAX_ZOOM && unresolved.size; next++) {
    const nextNodes = groupAtZoom(eligible, next);
    const nextKeys = new Set(nextNodes.map(node => node.key));
    for (const [key, node] of unresolved) if (!nextKeys.has(key)) {
      node.nextExpansionZoom = next; unresolved.delete(key);
    }
  }
  return nodes;
}

export function mapNodeSelectionAncestors(selectedPlaceIds:readonly string[],
  places:readonly RockdevPlaceV4[]):Set<string>{
  const selected=new Set<string>();
  const byId=new Map(places.map(place=>[place.placeId,place]));
  for(const selectedId of selectedPlaceIds){
    let current:string|null=selectedId;
    const seen=new Set<string>();
    while(current&&!seen.has(current)){
      seen.add(current);selected.add(current);current=byId.get(current)?.parentPlaceId??null;
    }
  }
  return selected;
}
