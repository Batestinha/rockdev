import { z } from "zod";
import { GeoJsonPointSchema, UuidSchema } from "./common.js";
import { RockdevPlaceDisplayNameSchema,RockdevPhysicalKindSchema, RockdevPlaceArchiveQuerySchema, RockdevPlaceKindSchema, RockdevPlaceLifecycleSchema, RockdevDisplayLifecycleSchema, RockdevPlaceSourceSchema } from "./rockdev-places.js";
import { normalizeSearchQuery } from "./search-text.js";
import {RockdevIncludeBustedQuerySchema} from "./rockdev-visibility.js";
import {
  CharacteristicReadValueSchema,
  PlaceCharacteristicFilterListSchema,
  PlaceCharacteristicFilterQuerySchema,
} from "./characteristics.js";

const Page = { cursor: UuidSchema.optional(), limit: z.coerce.number().int().min(1).max(100).default(50),
  includeArchived: RockdevPlaceArchiveQuerySchema, includeBusted: RockdevIncludeBustedQuerySchema };
export const RockdevPlaceChildrenQuerySchema = z.object({ ...Page, parentPlaceId: UuidSchema.optional() }).strict();
export const RockdevPlaceSearchQuerySchema = z.object({ ...Page,
  q: z.string().trim().max(240).default("").transform(normalizeSearchQuery).pipe(z.string().max(240)),
  kind: RockdevPlaceKindSchema.optional(), lifecycle: RockdevPlaceLifecycleSchema.optional(),
  ancestorPlaceId: UuidSchema.optional(),
}).strict();
export const RockdevPlaceSearchQueryV3Schema=RockdevPlaceSearchQuerySchema.extend({
  characteristicFilters:PlaceCharacteristicFilterQuerySchema,
}).strict();
export const RockdevPlacePageScopeSchema = z.object({
  mode: z.enum(["CHILDREN","SEARCH"]), parentPlaceId: UuidSchema.nullable(), q: z.string().max(240),
  kind: RockdevPlaceKindSchema.nullable(), lifecycle: RockdevPlaceLifecycleSchema.nullable(), includeArchived: z.boolean(),
  includeBusted: z.boolean().optional(),
  cursor: UuidSchema.nullable(), limit: z.number().int().min(1).max(100),
  ancestorPlaceId: UuidSchema.nullable(),
}).strict();
export type RockdevPlacePageScope = z.infer<typeof RockdevPlacePageScopeSchema>;
export function rockdevPlacePageScope(mode: RockdevPlacePageScope["mode"], raw: unknown): RockdevPlacePageScope {
  if (mode === "CHILDREN") {
    const query = RockdevPlaceChildrenQuerySchema.parse(raw);
    return { mode,parentPlaceId: query.parentPlaceId?.toLowerCase() ?? null,ancestorPlaceId:null,q:"",kind:null,lifecycle:null,
      includeArchived:query.includeArchived,cursor:query.cursor?.toLowerCase() ?? null,limit:query.limit,
      ...(query.includeBusted!==undefined?{includeBusted:query.includeBusted}:{}) };
  }
  const query=RockdevPlaceSearchQuerySchema.parse(raw);
  return { mode,parentPlaceId:null,ancestorPlaceId:query.ancestorPlaceId?.toLowerCase() ?? null,q:query.q,kind:query.kind ?? null,lifecycle:query.lifecycle ?? null,
    includeArchived:query.includeArchived,cursor:query.cursor?.toLowerCase() ?? null,limit:query.limit,
    ...(query.includeBusted!==undefined?{includeBusted:query.includeBusted}:{}) };
}
export const RockdevPlacePageScopeV3Schema=RockdevPlacePageScopeSchema.extend({
  characteristicFilters: PlaceCharacteristicFilterListSchema,
}).strict();
export type RockdevPlacePageScopeV3=z.infer<typeof RockdevPlacePageScopeV3Schema>;
export function rockdevPlacePageScopeV3(mode:RockdevPlacePageScopeV3["mode"],raw:unknown):RockdevPlacePageScopeV3{
  if(mode==="CHILDREN")return {...rockdevPlacePageScope(mode,raw),characteristicFilters:[]};
  const query=RockdevPlaceSearchQueryV3Schema.parse(raw);
  return {mode,parentPlaceId:null,ancestorPlaceId:query.ancestorPlaceId?.toLowerCase()??null,q:query.q,
    kind:query.kind??null,lifecycle:query.lifecycle??null,includeArchived:query.includeArchived,
    cursor:query.cursor?.toLowerCase()??null,limit:query.limit,characteristicFilters:query.characteristicFilters,
    ...(query.includeBusted!==undefined?{includeBusted:query.includeBusted}:{})};
}
const RockdevPlaceBrowseEntryBaseSchema = z.object({
  placeId: UuidSchema, name: RockdevPlaceDisplayNameSchema, kind: RockdevPlaceKindSchema, source: RockdevPlaceSourceSchema,
  featureKind: RockdevPhysicalKindSchema.nullable().optional(),
  lifecycle: RockdevDisplayLifecycleSchema, parentPlaceId: UuidSchema.nullable(), depth: z.number().int().min(0).max(32),
  location: GeoJsonPointSchema.nullable(), hasChildren: z.boolean(),
  breadcrumbs: z.array(z.object({placeId:UuidSchema,name:RockdevPlaceDisplayNameSchema,kind:z.enum(["REGION","AREA","SECTOR"])}).strict()).max(32),
}).strict();

function validateBrowseEntry(
  place: z.infer<typeof RockdevPlaceBrowseEntryBaseSchema>,
  context: z.RefinementCtx,
): void {
  if ((place.kind==="BOULDER" && place.hasChildren) || (place.kind!=="BOULDER" && place.location===null)) {
    context.addIssue({code:z.ZodIssueCode.custom,message:"Place browse geometry or child state is invalid"});
  }
}

export const RockdevPlaceBrowseEntrySchema = RockdevPlaceBrowseEntryBaseSchema.superRefine(validateBrowseEntry);
export type RockdevPlaceBrowseEntry = z.infer<typeof RockdevPlaceBrowseEntrySchema>;
export const RockdevPlaceBrowseEntryV3Schema=RockdevPlaceBrowseEntryBaseSchema.extend({
  characteristics:z.array(CharacteristicReadValueSchema).max(32),
}).strict().superRefine(validateBrowseEntry);
export const RockdevPlacePageResponseSchema = z.object({
  schemaVersion:z.literal(2),contract:z.literal("topomare.rockdev.place-page.v2"),scope:RockdevPlacePageScopeSchema,
  places:z.array(RockdevPlaceBrowseEntrySchema).max(100),nextCursor:UuidSchema.nullable(),
}).strict().superRefine((page,context)=>{
  if(page.places.length>page.scope.limit || new Set(page.places.map(row=>row.placeId)).size!==page.places.length ||
    (page.nextCursor!==null && page.nextCursor!==page.places.at(-1)?.placeId) || page.places.some(place=>
      place.placeId===page.scope.cursor || (page.scope.mode==="CHILDREN" && place.parentPlaceId!==page.scope.parentPlaceId) ||

      (page.scope.ancestorPlaceId!==null && place.placeId!==page.scope.ancestorPlaceId && !place.breadcrumbs.some(parent=>parent.placeId===page.scope.ancestorPlaceId)) ||
      (page.scope.kind!==null && place.kind!==page.scope.kind) || (page.scope.lifecycle!==null && place.lifecycle!==page.scope.lifecycle))) {
    context.addIssue({code:z.ZodIssueCode.custom,message:"Place page does not match its scope, size or cursor"});
  }
});
export type RockdevPlacePageResponse = z.infer<typeof RockdevPlacePageResponseSchema>;
export const RockdevPlacePageResponseV3Schema=z.object({
  schemaVersion:z.literal(3),contract:z.literal("topomare.rockdev.place-page.v3"),scope:RockdevPlacePageScopeV3Schema,
  places:z.array(RockdevPlaceBrowseEntryV3Schema).max(100),nextCursor:UuidSchema.nullable(),
}).strict().superRefine((page,context)=>{
  if(page.places.length>page.scope.limit||new Set(page.places.map(row=>row.placeId)).size!==page.places.length||
    (page.nextCursor!==null&&page.nextCursor!==page.places.at(-1)?.placeId)||page.places.some(place=>
      place.placeId===page.scope.cursor||(page.scope.mode==="CHILDREN"&&place.parentPlaceId!==page.scope.parentPlaceId)||
      (page.scope.ancestorPlaceId!==null&&place.placeId!==page.scope.ancestorPlaceId&&!place.breadcrumbs.some(parent=>parent.placeId===page.scope.ancestorPlaceId))||
      (page.scope.kind!==null&&place.kind!==page.scope.kind)||(page.scope.lifecycle!==null&&place.lifecycle!==page.scope.lifecycle)))
    context.addIssue({code:z.ZodIssueCode.custom,message:"Place page does not match its scope, size or cursor"});
});
export type RockdevPlacePageResponseV3=z.infer<typeof RockdevPlacePageResponseV3Schema>;
