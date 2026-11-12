import { z } from "zod";
import { RockdevPlaceKindSchema, RockdevPlaceV5Schema } from "./rockdev-places.js";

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

// Active hierarchy presentation is owned by Rockexplorer. The schemas above
// remain available for historical native snapshots.
export {MAP_PLACE_EXPANSION_ZOOMS,MAP_NODE_COLLISION_PIXELS,mapHierarchyExpansion,buildMapNodesV1,
  mapPlaceOverlapV1,mapNodeSelectionAncestors} from '@topomare/rockexplorer/map/hierarchy';
export type {MapHierarchyExpansion,MapNodeViewportBoundsV1} from '@topomare/rockexplorer/map/hierarchy';
import type {MapNodeV1 as PresentedMapNode} from '@topomare/rockexplorer/map/hierarchy';

/** A presented node in the published map-nodes.v1 shape. Rockexplorer 1.17+ tags group members with their marker
 * family and far-zoom groups with their area; those stay in the browser, so every grouped viewport stops failing this
 * strict contract with 400 (2026-11-12). Expansion zooms are whole. */
export function contractMapNodeV1(node:PresentedMapNode):MapNodeV1{
  const common={key:node.key,point:node.point,bounds:node.bounds,immediateMemberCount:node.immediateMemberCount,
    underlyingPlaceCount:node.underlyingPlaceCount,children:node.children.map(({family:_family,...child})=>child),
    nextExpansionZoom:node.nextExpansionZoom===null?null:Math.min(22,Math.ceil(node.nextExpansionZoom))};
  return MapNodeV1Schema.parse(node.kind==='PLACE'?{...common,kind:'PLACE',placeId:node.placeId}:{...common,kind:'COUNT_GROUP'});
}
