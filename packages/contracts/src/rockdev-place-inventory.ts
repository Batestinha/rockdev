import {z} from 'zod';
import {GeoJsonPointSchema,IsoDateTimeSchema,UuidSchema} from './common.js';
import {DiscoveryKindSchema} from './rockdev-discovery.js';
import {RockdevPlaceDisplayNameSchema,RockdevPhysicalKindSchema,RockdevPlaceKindSchema,RockdevPlaceLifecycleSchema, RockdevDisplayLifecycleSchema,RockdevPlaceSourceSchema} from './rockdev-places.js';
import {normalizeSearchQuery} from './search-text.js';
import {CharacteristicReadValueSchema,PlaceCharacteristicFilterQuerySchema} from './characteristics.js';

export const RockdevPlaceInventoryQuerySchema=z.object({
  q:z.string().trim().max(240).default('').transform(normalizeSearchQuery).pipe(z.string().max(240)),
  kind:z.union([RockdevPlaceKindSchema,DiscoveryKindSchema]).optional(),
  lifecycle:z.union([RockdevPlaceLifecycleSchema,z.enum(['UNREVIEWED','ARCHIVED'])]).optional(),
  includeArchived:z.union([z.boolean(),z.enum(['true','false']).transform(value=>value==='true')]).default(false),
  includeCandidates:z.union([z.boolean(),z.enum(['true','false']).transform(value=>value==='true')]).default(true),
  limit:z.coerce.number().int().min(1).max(1000).default(250),
  cursor:z.string().max(200).optional(),
  characteristicFilters:PlaceCharacteristicFilterQuerySchema,
}).strict();
export type RockdevPlaceInventoryQuery=z.infer<typeof RockdevPlaceInventoryQuerySchema>;

const BreadcrumbSchema=z.object({placeId:UuidSchema,name:RockdevPlaceDisplayNameSchema,kind:z.enum(['REGION','AREA','SECTOR','SEARCH_AREA'])}).strict();
export const RockdevPlaceInventoryCandidateSchema=z.object({recordType:z.literal('CANDIDATE'),candidateId:UuidSchema,objectId:UuidSchema,
  name:z.string().min(1).max(240),kind:DiscoveryKindSchema,lifecycle:z.literal('UNREVIEWED'),score:z.number().min(0).max(1),
  modalities:z.array(z.enum(['LIDAR','VISUAL'])).min(1).optional(),parentPlaceId:UuidSchema.nullable(),location:GeoJsonPointSchema,
  breadcrumbs:z.array(BreadcrumbSchema).max(32),generatedAt:IsoDateTimeSchema.optional(),jobId:UuidSchema.optional(),
  detectorSourceId:z.string().min(1).max(200).optional()}).strict();
export const RockdevPlaceInventorySavedSchema=z.object({recordType:z.literal('PLACE'),placeId:UuidSchema,name:RockdevPlaceDisplayNameSchema,
  kind:RockdevPlaceKindSchema,source:RockdevPlaceSourceSchema,featureKind:RockdevPhysicalKindSchema.nullable().optional(),
  lifecycle:z.union([RockdevDisplayLifecycleSchema,z.literal('ARCHIVED')]),parentPlaceId:UuidSchema.nullable(),location:GeoJsonPointSchema.nullable(),
  breadcrumbs:z.array(BreadcrumbSchema).max(32),createdAt:IsoDateTimeSchema.optional(),createdById:UuidSchema.nullable().optional(),
  lastHumanEditAt:IsoDateTimeSchema.nullable().optional(),lastHumanEditorId:UuidSchema.nullable().optional()}).strict();
export const RockdevPlaceInventoryItemSchema=z.discriminatedUnion('recordType',[RockdevPlaceInventorySavedSchema,RockdevPlaceInventoryCandidateSchema]);
type RockdevPlaceInventoryItemBase=z.infer<typeof RockdevPlaceInventoryItemSchema>;

const v2Candidate=RockdevPlaceInventoryCandidateSchema.extend({generatedAt:IsoDateTimeSchema,jobId:UuidSchema,
  detectorSourceId:z.string().min(1).max(200)});
const v2Saved=RockdevPlaceInventorySavedSchema.extend({createdAt:IsoDateTimeSchema,createdById:UuidSchema.nullable(),
  lastHumanEditAt:IsoDateTimeSchema.nullable(),lastHumanEditorId:UuidSchema.nullable()});
const v2Item=z.discriminatedUnion('recordType',[v2Saved,v2Candidate]);
export const RockdevPlaceInventorySavedV3Schema=v2Saved.extend({
  characteristics:z.array(CharacteristicReadValueSchema).max(32),
}).strict();
const v3Item=z.discriminatedUnion('recordType',[RockdevPlaceInventorySavedV3Schema,v2Candidate]);
export type RockdevPlaceInventoryItem=RockdevPlaceInventoryItemBase|z.infer<typeof RockdevPlaceInventorySavedV3Schema>;
const responseBase={truncated:z.boolean(),nextCursor:z.string().max(200).nullable()};
export const RockdevPlaceInventoryResponseSchema=z.discriminatedUnion('schemaVersion',[
  z.object({schemaVersion:z.literal(1),contract:z.literal('topomare.rockdev.place-inventory.v1'),
    entries:z.array(RockdevPlaceInventoryItemSchema).max(1000),...responseBase}).strict(),
  z.object({schemaVersion:z.literal(2),contract:z.literal('topomare.rockdev.place-inventory.v2'),
    entries:z.array(v2Item).max(1000),...responseBase}).strict(),
  z.object({schemaVersion:z.literal(3),contract:z.literal('topomare.rockdev.place-inventory.v3'),
    entries:z.array(v3Item).max(1000),...responseBase}).strict(),
]).superRefine((value,context)=>{
    const keys=value.entries.map(entry=>entry.recordType==='PLACE'?`place:${entry.placeId}`:`candidate:${entry.objectId}`);
    if(new Set(keys).size!==keys.length)context.addIssue({code:z.ZodIssueCode.custom,message:'Inventory contains duplicate records'});
  });
export type RockdevPlaceInventoryResponse=z.infer<typeof RockdevPlaceInventoryResponseSchema>;
