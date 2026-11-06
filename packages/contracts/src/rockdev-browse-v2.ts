import {z} from "zod";
import {ClimbingEditorBrowseQuerySchema,ClimbingEditorBrowseKindSchema,ClimbingEditorBrowsePathPartSchema,
  ClimbingEditorBrowseNodeSchema,type ClimbingEditorBrowseNode} from '@topomare/rockexplorer/climbing/editor-browse';
import {CharacteristicFilterQueryParameterV2Schema,CharacteristicFilterQueryV2Schema} from "./characteristic-filter-catalog.js";
import {RockdevBrowseArchiveFilterSchema} from "./rockdev-topo.js";
import {RockdevMapViewportQuerySchema} from "./rockdev-places.js";

export const ROCKDEV_BROWSE_PAGE_V2_CONTRACT="topomare.rockdev.browse-page.v2" as const;
// The active inventory wire remains compatible while its shape and semantics
// come from the same owner as its climbing data.
export const RockdevBrowseQueryV2Schema=ClimbingEditorBrowseQuerySchema;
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
export const RockdevBrowseNodeKindV2Schema=ClimbingEditorBrowseKindSchema;
export const RockdevBrowsePathPartV2Schema=ClimbingEditorBrowsePathPartSchema;
export type RockdevBrowseNodeV2=ClimbingEditorBrowseNode;
export const RockdevBrowseNodeV2Schema:z.ZodType<RockdevBrowseNodeV2>=ClimbingEditorBrowseNodeSchema;
export type RockdevBrowsePageV2={schemaVersion:2;contract:typeof ROCKDEV_BROWSE_PAGE_V2_CONTRACT;
  mode:'TREE'|'FLAT';nodes:RockdevBrowseNodeV2[];nextCursor:string|null;filterCatalogVersion:1};
// Keep the old transport envelope small; all node validation belongs to the owner.
export const RockdevBrowsePageV2Schema:z.ZodType<RockdevBrowsePageV2>=z.object({schemaVersion:z.literal(2),
  contract:z.literal(ROCKDEV_BROWSE_PAGE_V2_CONTRACT),mode:z.enum(['TREE','FLAT']),
  nodes:z.array(RockdevBrowseNodeV2Schema).max(100),nextCursor:z.string().min(1).max(512).nullable(),filterCatalogVersion:z.literal(1)}).strict()
  .superRefine((page,context)=>{
    if(new Set(page.nodes.map(node=>node.nodeId)).size!==page.nodes.length)
      context.addIssue({code:'custom',message:'browse node IDs must be unique'});
  });
export const RockdevBrowseFilterListV2Schema=CharacteristicFilterQueryV2Schema;
