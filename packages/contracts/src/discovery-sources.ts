import {z} from 'zod';
import {UuidSchema,IsoDateTimeSchema} from './common.js';
import {DiscoveryAreaTypeSchema} from './discovery-area-types.js';

export const BuiltinCandidatePipelineSchema=z.enum(['LIDAR_SCANNER','ESPELEO_PT','OSM_FEATURES']);
export const CustomCandidatePipelineSchema=z.string().regex(/^CUSTOM_[A-F0-9]{32}$/u);
export const ImportedPipelineKeySchema=z.union([z.enum(['ESPELEO_PT','OSM_FEATURES']),CustomCandidatePipelineSchema]);
export const DiscoverySourceKeySchema=z.union([BuiltinCandidatePipelineSchema,CustomCandidatePipelineSchema]);
export const OpportunitySourceSchema=z.object({key:DiscoverySourceKeySchema,label:z.string().min(1).max(200)}).strict();
export type OpportunitySource=z.infer<typeof OpportunitySourceSchema>;
export const DiscoverySourceConfigurationSchema=z.object({requestId:UuidSchema,key:CustomCandidatePipelineSchema.optional(),
  expectedRevision:z.number().int().nonnegative(),label:z.string().trim().min(1).max(200),attribution:z.string().trim().min(1).max(200),
  referenceUrl:z.string().url().max(500).nullable()}).strict();
export const DiscoverySourceToggleSchema=z.object({requestId:UuidSchema,expectedRevision:z.number().int().positive(),enabled:z.boolean()}).strict();
export const DiscoveryImportMappingSchema=z.object({idField:z.string().max(160).default(''),nameField:z.string().max(160).default(''),
  areaType:DiscoveryAreaTypeSchema.default('UNCLASSIFIED')}).strict();
export const DiscoveryImportRequestSchema=z.object({requestId:UuidSchema,expectedRevision:z.number().int().positive(),
  fileName:z.string().min(1).max(250).optional(),document:z.unknown().optional(),mapping:DiscoveryImportMappingSchema.optional()}).strict();
export const DiscoveryImportActionSchema=z.object({requestId:UuidSchema,expectedRevision:z.number().int().positive()}).strict();
export const DiscoveryImportStateSchema=z.enum(['QUEUED','RUNNING','PREVIEW','ACTIVATING','ACTIVE','FAILED']);
export const DiscoveryImportPreviewSchema=z.object({total:z.number().int().nonnegative(),added:z.number().int().nonnegative(),
  changed:z.number().int().nonnegative(),removed:z.number().int().nonnegative(),unchanged:z.number().int().nonnegative(),
  invalid:z.number().int().nonnegative(),errors:z.array(z.string().max(1000)).max(100),
  features:z.array(z.object({id:z.string(),label:z.string(),geometry:z.unknown()}).strict()).max(100),
  sampled:z.boolean()}).strict();
export type DiscoveryImportPreview=z.infer<typeof DiscoveryImportPreviewSchema>;
export const DiscoveryImportJobSchema=z.object({id:UuidSchema,key:ImportedPipelineKeySchema,state:DiscoveryImportStateSchema,
  createdAt:IsoDateTimeSchema,updatedAt:IsoDateTimeSchema,processed:z.number().int().nonnegative(),total:z.number().int().nonnegative().nullable(),
  stage:z.string().max(200),failure:z.string().max(2000).nullable(),snapshotId:UuidSchema.nullable(),preview:DiscoveryImportPreviewSchema.nullable()}).strict();
export type DiscoveryImportJob=z.infer<typeof DiscoveryImportJobSchema>;
export const DiscoverySourcesSchema=z.object({schemaVersion:z.literal(1),sources:z.array(z.object({
  key:DiscoverySourceKeySchema,label:z.string(),attribution:z.string().nullable(),referenceUrl:z.string().url().nullable(),
  candidateClasses:z.array(z.enum(['MACHINE_CLIFF','MACHINE_BOULDER','COMPLEX_CLUSTER','ROCKFALL_RECEIVING','EXPOSED_BEDROCK','UNCLASSIFIED'])).max(6).optional(),
  enabled:z.boolean(),revision:z.number().int().positive(),custom:z.boolean(),
  activeSnapshot:z.object({id:UuidSchema,records:z.number().int().nonnegative(),activatedAt:IsoDateTimeSchema,sourcePublishedAt:IsoDateTimeSchema.nullable()}).strict().nullable(),
  jobs:z.array(DiscoveryImportJobSchema).max(10),
}).strict()).max(200)}).strict();
export type DiscoverySources=z.infer<typeof DiscoverySourcesSchema>;
