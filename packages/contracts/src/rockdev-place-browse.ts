import { z } from "zod";
import { GeoJsonPointSchema, UuidSchema } from "./common.js";
import { RockdevPlaceArchiveQuerySchema, RockdevPlaceKindSchema, RockdevPlaceLifecycleSchema, RockdevPlaceSourceSchema } from "./rockdev-places.js";

const Page = { cursor: UuidSchema.optional(), limit: z.coerce.number().int().min(1).max(100).default(50), includeArchived: RockdevPlaceArchiveQuerySchema };
export const RockdevPlaceChildrenQuerySchema = z.object({ ...Page, parentPlaceId: UuidSchema.optional() }).strict();
export const RockdevPlaceSearchQuerySchema = z.object({ ...Page,
  q: z.string().trim().max(240).default("").transform(value=>value.normalize("NFKC").toLowerCase()).pipe(z.string().max(240)),
  kind: RockdevPlaceKindSchema.optional(), lifecycle: RockdevPlaceLifecycleSchema.optional(),
  ancestorPlaceId: UuidSchema.optional(),
}).strict();
export const RockdevPlacePageScopeSchema = z.object({
  mode: z.enum(["CHILDREN","SEARCH"]), parentPlaceId: UuidSchema.nullable(), q: z.string().max(240),
  kind: RockdevPlaceKindSchema.nullable(), lifecycle: RockdevPlaceLifecycleSchema.nullable(), includeArchived: z.boolean(),
  cursor: UuidSchema.nullable(), limit: z.number().int().min(1).max(100),
  ancestorPlaceId: UuidSchema.nullable(),
}).strict();
export type RockdevPlacePageScope = z.infer<typeof RockdevPlacePageScopeSchema>;
export function rockdevPlacePageScope(mode: RockdevPlacePageScope["mode"], raw: unknown): RockdevPlacePageScope {
  if (mode === "CHILDREN") {
    const query = RockdevPlaceChildrenQuerySchema.parse(raw);
    return { mode,parentPlaceId: query.parentPlaceId?.toLowerCase() ?? null,ancestorPlaceId:null,q:"",kind:null,lifecycle:null,
      includeArchived:query.includeArchived,cursor:query.cursor?.toLowerCase() ?? null,limit:query.limit };
  }
  const query=RockdevPlaceSearchQuerySchema.parse(raw);
  return { mode,parentPlaceId:null,ancestorPlaceId:query.ancestorPlaceId?.toLowerCase() ?? null,q:query.q,kind:query.kind ?? null,lifecycle:query.lifecycle ?? null,
    includeArchived:query.includeArchived,cursor:query.cursor?.toLowerCase() ?? null,limit:query.limit };
}
export const RockdevPlaceBrowseEntrySchema = z.object({
  placeId: UuidSchema, name: z.string().min(1).max(240), kind: RockdevPlaceKindSchema, source: RockdevPlaceSourceSchema,
  lifecycle: RockdevPlaceLifecycleSchema, parentPlaceId: UuidSchema.nullable(), depth: z.number().int().min(0).max(32),
  location: GeoJsonPointSchema.nullable(), hasChildren: z.boolean(),
  breadcrumbs: z.array(z.object({placeId:UuidSchema,name:z.string().min(1).max(240),kind:z.enum(["REGION","AREA","SECTOR"])}).strict()).max(32),
}).strict().superRefine((place,context)=>{
  if ((place.kind==="BOULDER" && place.hasChildren) || (place.kind!=="BOULDER" && place.location===null)) {
    context.addIssue({code:z.ZodIssueCode.custom,message:"Place browse geometry or child state is invalid"});
  }
});
export type RockdevPlaceBrowseEntry = z.infer<typeof RockdevPlaceBrowseEntrySchema>;
export const RockdevPlacePageResponseSchema = z.object({
  schemaVersion:z.literal(2),contract:z.literal("topomare.rockdev.place-page.v2"),scope:RockdevPlacePageScopeSchema,
  places:z.array(RockdevPlaceBrowseEntrySchema).max(100),nextCursor:UuidSchema.nullable(),
}).strict().superRefine((page,context)=>{
  if(page.places.length>page.scope.limit || new Set(page.places.map(row=>row.placeId)).size!==page.places.length ||
    (page.nextCursor!==null && page.nextCursor!==page.places.at(-1)?.placeId) || page.places.some(place=>
      place.placeId===page.scope.cursor || (page.scope.mode==="CHILDREN" && place.parentPlaceId!==page.scope.parentPlaceId) ||
      (!page.scope.includeArchived && place.lifecycle==="ARCHIVED") ||
      (page.scope.ancestorPlaceId!==null && place.placeId!==page.scope.ancestorPlaceId && !place.breadcrumbs.some(parent=>parent.placeId===page.scope.ancestorPlaceId)) ||
      (page.scope.mode==="SEARCH" && !place.name.normalize("NFKC").toLowerCase().includes(page.scope.q)) ||
      (page.scope.kind!==null && place.kind!==page.scope.kind) || (page.scope.lifecycle!==null && place.lifecycle!==page.scope.lifecycle))) {
    context.addIssue({code:z.ZodIssueCode.custom,message:"Place page does not match its scope, size or cursor"});
  }
});
export type RockdevPlacePageResponse = z.infer<typeof RockdevPlacePageResponseSchema>;
