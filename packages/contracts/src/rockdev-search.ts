import { z } from "zod";
import { GeoJsonPointSchema, IsoDateTimeSchema, Sha256Schema, UuidSchema } from "./common.js";
import { RockdevPlaceBrowseEntrySchema,RockdevPlaceBrowseEntryV3Schema } from "./rockdev-place-browse.js";
import { RockdevPlaceArchiveQuerySchema, RockdevPlaceKindSchema, RockdevDisplayLifecycleSchema } from "./rockdev-places.js";
import {PlaceCharacteristicFilterQuerySchema} from "./characteristics.js";
import {RockdevIncludeBustedQuerySchema} from "./rockdev-visibility.js";
export { normalizeSearchText, normalizeSearchQuery, geographicTextScore } from "./search-text.js";

export const GeographicTerritorySchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,239}$/u);
export const GeographicBoundsSchema = z.object({
  west: z.coerce.number().min(-180).max(180), south: z.coerce.number().min(-90).max(90),
  east: z.coerce.number().min(-180).max(180), north: z.coerce.number().min(-90).max(90),
}).strict().refine(b => b.west < b.east && b.south < b.north, "Invalid geographic extent");
export const GeographicSearchSnapshotSchema = z.object({
  snapshotId: z.string().min(1).max(255), sourceUrl: z.string().url().max(2048),
  sourceSha256: Sha256Schema, snapshotAt: IsoDateTimeSchema,
  license: z.string().min(1).max(240), attribution: z.string().min(1).max(500),
  territories: z.array(GeographicTerritorySchema).min(1).max(1000).refine(items => new Set(items).size === items.length, "Geographic territories must be unique"),
}).strict();
export type GeographicSearchSnapshot = z.infer<typeof GeographicSearchSnapshotSchema>;
export const GeographicSearchEntrySchema = z.object({
  origin: z.literal("GEOGRAPHIC"), featureId: z.string().min(1).max(255), name: z.string().min(1).max(240),
  aliases: z.array(z.string().min(1).max(240)).max(32), category: z.string().min(1).max(80),
  locality: z.string().min(1).max(240).nullable(), localityRelation: z.enum(["WITHIN", "NEAR", "UNKNOWN"]),
  territory: GeographicTerritorySchema, location: GeoJsonPointSchema,
  bounds: GeographicBoundsSchema.nullable(), sourceSnapshotId: z.string().min(1).max(255),
  importance: z.number().min(0).max(1),
}).strict();
export type GeographicSearchEntry = z.infer<typeof GeographicSearchEntrySchema>;
export const RockdevSearchScopeSchema = z.enum(["ALL", "ROCKDEV", "GEOGRAPHIC"]);
export const RockdevSearchQuerySchema = z.object({
  q: z.string().trim().max(240).default(""), scope: RockdevSearchScopeSchema.default("ALL"),
  kind: RockdevPlaceKindSchema.optional(), lifecycle: RockdevDisplayLifecycleSchema.optional(),
  includeArchived: RockdevPlaceArchiveQuerySchema, ancestorPlaceId: UuidSchema.optional(),
  includeBusted: RockdevIncludeBustedQuerySchema,
  rockdevCursor: UuidSchema.optional(), geographicCursor: z.string().min(1).max(2048).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  longitude: z.coerce.number().min(-180).max(180).optional(), latitude: z.coerce.number().min(-90).max(90).optional(),
}).strict().refine(q => (q.longitude === undefined) === (q.latitude === undefined), "Search proximity requires both coordinates");
export type RockdevSearchQuery = z.infer<typeof RockdevSearchQuerySchema>;
const GroupState = z.enum(["READY", "UNAVAILABLE", "NOT_REQUESTED"]);
export const RockdevSearchResponseSchema = z.object({
  schemaVersion: z.literal(5), contract: z.literal("topomare.rockdev.search.v5"), query: RockdevSearchQuerySchema,
  rockdev: z.object({
    state: GroupState, entries: z.array(z.object({ origin: z.literal("ROCKDEV"), place: RockdevPlaceBrowseEntrySchema }).strict()).max(100),
    nextCursor: UuidSchema.nullable(), message: z.string().max(500).nullable(),
  }).strict(),
  geographic: z.object({
    state: GroupState, entries: z.array(GeographicSearchEntrySchema).max(100), nextCursor: z.string().max(2048).nullable(),
    message: z.string().max(500).nullable(), snapshot: GeographicSearchSnapshotSchema.nullable(),
    coverage: z.enum(["PORTUGAL", "DOWNLOADED", "UNAVAILABLE"]),
  }).strict(),
}).strict().superRefine((result, ctx) => {
  for (const key of ["rockdev", "geographic"] as const) {
    const group = result[key];
    if (group.entries.length > result.query.limit || (group.state !== "READY" && (group.entries.length || group.nextCursor))) {
      ctx.addIssue({ code: "custom", path: [key], message: "Search group does not match its state or limit" });
    }
  }
  if (result.geographic.coverage !== "DOWNLOADED" && result.geographic.entries.some(entry => entry.sourceSnapshotId !== result.geographic.snapshot?.snapshotId)) {
    ctx.addIssue({ code: "custom", path: ["geographic"], message: "Search entries belong to a different source snapshot" });
  }
});
export type RockdevSearchResponse = z.infer<typeof RockdevSearchResponseSchema>;
export const RockdevSearchQueryV6Schema=RockdevSearchQuerySchema.innerType().extend({
  characteristicFilters:PlaceCharacteristicFilterQuerySchema,
}).strict().refine(query=>(query.longitude===undefined)===(query.latitude===undefined),
  "Search proximity requires both coordinates");
export type RockdevSearchQueryV6=z.infer<typeof RockdevSearchQueryV6Schema>;
export const RockdevSearchResponseV6Schema=RockdevSearchResponseSchema.innerType().extend({
  schemaVersion:z.literal(6),contract:z.literal("topomare.rockdev.search.v6"),query:RockdevSearchQueryV6Schema,
  rockdev:z.object({state:GroupState,entries:z.array(z.object({origin:z.literal("ROCKDEV"),
    place:RockdevPlaceBrowseEntryV3Schema}).strict()).max(100),nextCursor:UuidSchema.nullable(),message:z.string().max(500).nullable()}).strict(),
}).strict().superRefine((result,context)=>{
  for(const key of ["rockdev","geographic"] as const){const group=result[key];
    if(group.entries.length>result.query.limit||(group.state!=="READY"&&(group.entries.length||group.nextCursor)))
      context.addIssue({code:"custom",path:[key],message:"Search group does not match its state or limit"});}
  if(result.geographic.coverage!=="DOWNLOADED"&&result.geographic.entries.some(entry=>entry.sourceSnapshotId!==result.geographic.snapshot?.snapshotId))
    context.addIssue({code:"custom",path:["geographic"],message:"Search entries belong to a different source snapshot"});
});
export type RockdevSearchResponseV6=z.infer<typeof RockdevSearchResponseV6Schema>;
export const GeographicOfflineRequestSchema = GeographicBoundsSchema.refine(b =>
  (b.east - b.west) * (b.north - b.south) * 12392 * Math.cos((b.north + b.south) * Math.PI / 360) <= 500,
"Choose a geographic search extent no larger than 500 square kilometres");
export const GeographicOfflineRegionSchema = z.object({
  schemaVersion: z.literal(5), contract: z.literal("topomare.rockdev.geographic-search-pack.v5"),
  snapshot: GeographicSearchSnapshotSchema, bounds: GeographicOfflineRequestSchema,
  entries: z.array(GeographicSearchEntrySchema).max(50_000),
}).strict().superRefine((region, ctx) => {
  if (new Set(region.entries.map(entry => entry.featureId)).size !== region.entries.length ||
      region.entries.some(entry => entry.sourceSnapshotId !== region.snapshot.snapshotId)) {
    ctx.addIssue({ code: "custom", message: "Geographic pack contains duplicate or foreign source entries" });
  }
});
export type GeographicOfflineRegion = z.infer<typeof GeographicOfflineRegionSchema>;
