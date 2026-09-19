import {z} from 'zod';
import {GeoJsonPointSchema,UuidSchema} from './common.js';
import {DiscoveryKindSchema} from './rockdev-discovery.js';
import {RockdevPhysicalKindSchema,RockdevPlaceKindSchema,RockdevPlaceLifecycleSchema,RockdevPlaceSourceSchema} from './rockdev-places.js';
import {normalizeSearchQuery} from './search-text.js';

export const RockdevPlaceInventoryQuerySchema=z.object({
  q:z.string().trim().max(240).default('').transform(normalizeSearchQuery).pipe(z.string().max(240)),
  kind:z.union([RockdevPlaceKindSchema,DiscoveryKindSchema]).optional(),
  lifecycle:z.union([RockdevPlaceLifecycleSchema,z.enum(['UNREVIEWED','ARCHIVED'])]).optional(),
  includeArchived:z.union([z.boolean(),z.enum(['true','false']).transform(value=>value==='true')]).default(false),
  includeCandidates:z.union([z.boolean(),z.enum(['true','false']).transform(value=>value==='true')]).default(true),
  limit:z.coerce.number().int().min(1).max(1000).default(250),
  cursor:z.string().max(200).optional(),
}).strict();
export type RockdevPlaceInventoryQuery=z.infer<typeof RockdevPlaceInventoryQuerySchema>;

const BreadcrumbSchema=z.object({placeId:UuidSchema,name:z.string().min(1).max(240),kind:z.enum(['REGION','AREA','SECTOR','SEARCH_AREA'])}).strict();
export const RockdevPlaceInventoryCandidateSchema=z.object({recordType:z.literal('CANDIDATE'),candidateId:UuidSchema,objectId:UuidSchema,
  name:z.string().min(1).max(240),kind:DiscoveryKindSchema,lifecycle:z.literal('UNREVIEWED'),score:z.number().min(0).max(1),
  modalities:z.array(z.enum(['LIDAR','VISUAL'])).min(1).optional(),parentPlaceId:UuidSchema.nullable(),location:GeoJsonPointSchema,
  breadcrumbs:z.array(BreadcrumbSchema).max(32)}).strict();
export const RockdevPlaceInventorySavedSchema=z.object({recordType:z.literal('PLACE'),placeId:UuidSchema,name:z.string().min(1).max(240),
  kind:RockdevPlaceKindSchema,source:RockdevPlaceSourceSchema,featureKind:RockdevPhysicalKindSchema.nullable().optional(),
  lifecycle:z.union([RockdevPlaceLifecycleSchema,z.literal('ARCHIVED')]),parentPlaceId:UuidSchema.nullable(),location:GeoJsonPointSchema.nullable(),
  breadcrumbs:z.array(BreadcrumbSchema).max(32)}).strict();
export const RockdevPlaceInventoryItemSchema=z.discriminatedUnion('recordType',[RockdevPlaceInventorySavedSchema,RockdevPlaceInventoryCandidateSchema]);
export type RockdevPlaceInventoryItem=z.infer<typeof RockdevPlaceInventoryItemSchema>;

export const RockdevPlaceInventoryResponseSchema=z.object({schemaVersion:z.literal(1),contract:z.literal('topomare.rockdev.place-inventory.v1'),
  entries:z.array(RockdevPlaceInventoryItemSchema).max(1000),truncated:z.boolean(),nextCursor:z.string().max(200).nullable()}).strict().superRefine((value,context)=>{
    const keys=value.entries.map(entry=>entry.recordType==='PLACE'?`place:${entry.placeId}`:`candidate:${entry.objectId}`);
    if(new Set(keys).size!==keys.length)context.addIssue({code:z.ZodIssueCode.custom,message:'Inventory contains duplicate records'});
  });
export type RockdevPlaceInventoryResponse=z.infer<typeof RockdevPlaceInventoryResponseSchema>;
