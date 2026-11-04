import {z} from "zod";
import {CharacteristicFilterQueryParameterV2Schema,CharacteristicFilterQueryV2Schema} from "./characteristic-filter-catalog.js";
import {CharacteristicReadValueSchema} from "./characteristics.js";
import {IsoDateTimeSchema,UuidSchema} from "./common.js";
import {RockdevBrowseArchiveFilterSchema,RockdevBrowseSortSchema} from "./rockdev-topo.js";
import {RockdevPlaceDisplayNameSchema,RockdevMapViewportQuerySchema} from "./rockdev-places.js";
import {RockdevIncludeBustedQuerySchema} from "./rockdev-visibility.js";

export const ROCKDEV_BROWSE_PAGE_V2_CONTRACT="topomare.rockdev.browse-page.v2" as const;
export const RockdevBrowseQueryV2Schema=z.object({
  mode:z.enum(["TREE","FLAT"]).default("TREE"),
  records:z.enum(["ALL","PLACES","CANDIDATES"]).optional(),
  // Asked for, so a page already open on a device that doesn't know landmarks keeps working.
  landmarks:z.enum(["INCLUDE"]).optional(),
  parentNodeId:z.string().regex(/^(?:place|photo|problem|candidate|landmark):[0-9a-f-]{36}$|^branch:(?:ungrouped|candidates)$/u).optional(),
  q:z.string().trim().max(240).default(""),
  kind:z.enum(["REGION","AREA","SECTOR","BOULDER","SEARCH_AREA","LOW_CLIFF","CLIFF_TO_APRON","PHOTO","PROBLEM","CANDIDATE"]).optional(),
  stage:z.string().trim().min(1).max(80).optional(),
  includeBusted:RockdevIncludeBustedQuerySchema,
  archive:RockdevBrowseArchiveFilterSchema.default("ACTIVE"),
  sort:RockdevBrowseSortSchema.default("PATH_ASC"),
  characteristicFilters:CharacteristicFilterQueryParameterV2Schema,
  cursor:z.string().min(1).max(512).optional(),
  limit:z.coerce.number().int().min(1).max(100).default(50),
}).strict();
export type RockdevBrowseQueryV2=z.infer<typeof RockdevBrowseQueryV2Schema>;
export const RockdevMapNodeViewportQuerySchema=RockdevMapViewportQuerySchema.innerType()
  .omit({characteristicFilters:true}).extend({characteristicFilters:CharacteristicFilterQueryParameterV2Schema,
    archive:RockdevBrowseArchiveFilterSchema.default("ACTIVE"),
    q:RockdevBrowseQueryV2Schema.shape.q,kind:RockdevBrowseQueryV2Schema.shape.kind,
    stage:RockdevBrowseQueryV2Schema.shape.stage}).strict()
  .superRefine((query,context)=>{
    if(query.west>=query.east||query.south>=query.north)context.addIssue({code:"custom",message:"place viewport is inverted"});
  });
export const RockdevPlaceViewportQueryV7Schema=RockdevMapNodeViewportQuerySchema.superRefine((query,context)=>{
  if(query.east-query.west>30||query.north-query.south>20)context.addIssue({code:"custom",message:"place viewport exceeds its bound"});
});
export const RockdevBrowseNodeKindV2Schema=z.enum(["REGION","AREA","SECTOR","BOULDER","SEARCH_AREA","PHOTO","PROBLEM","CANDIDATE","LANDMARK","BRANCH"]);
const NodeId=z.string().regex(/^(?:place|photo|problem|candidate|landmark):[0-9a-f-]{36}$|^branch:(?:ungrouped|candidates)$/u);
export const RockdevBrowsePathPartV2Schema=z.object({nodeId:NodeId,name:RockdevPlaceDisplayNameSchema,kind:RockdevBrowseNodeKindV2Schema}).strict();
export const RockdevBrowseNodeV2Schema=z.object({
  nodeId:NodeId,parentNodeId:NodeId.nullable(),kind:RockdevBrowseNodeKindV2Schema,
  name:RockdevPlaceDisplayNameSchema,path:z.array(RockdevBrowsePathPartV2Schema).max(36),
  placeId:UuidSchema.nullable(),candidateId:UuidSchema.nullable(),photoId:UuidSchema.nullable(),problemId:UuidSchema.nullable(),
  mapPlaceId:UuidSchema.nullable(),stage:z.string().min(1).max(80),archiveState:z.enum(["ACTIVE","ARCHIVED"]),
  lastEditedAt:IsoDateTimeSchema,grade:z.string().max(100).nullable(),description:z.string().max(10000).nullable(),
  characteristics:z.array(CharacteristicReadValueSchema).max(32),matched:z.boolean(),hasChildren:z.boolean(),
}).strict().superRefine((node,context)=>{
  if(node.path.at(-1)?.nodeId!==node.nodeId||node.path.at(-2)?.nodeId!==node.parentNodeId&&node.parentNodeId!==null)
    context.addIssue({code:"custom",message:"node path must end with its identity and parent"});
});
export type RockdevBrowseNodeV2=z.infer<typeof RockdevBrowseNodeV2Schema>;
export const RockdevBrowsePageV2Schema=z.object({schemaVersion:z.literal(2),contract:z.literal(ROCKDEV_BROWSE_PAGE_V2_CONTRACT),
  mode:z.enum(["TREE","FLAT"]),nodes:z.array(RockdevBrowseNodeV2Schema).max(100),nextCursor:z.string().min(1).max(512).nullable(),
  filterCatalogVersion:z.literal(1),
}).strict().superRefine((page,context)=>{
  if(new Set(page.nodes.map(node=>node.nodeId)).size!==page.nodes.length)context.addIssue({code:"custom",message:"browse node IDs must be unique"});
});
export type RockdevBrowsePageV2=z.infer<typeof RockdevBrowsePageV2Schema>;
export const RockdevBrowseFilterListV2Schema=CharacteristicFilterQueryV2Schema;
