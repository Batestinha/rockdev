import {z} from 'zod';
import {IsoDateTimeSchema,Sha256Schema,UuidSchema} from './common.js';
import {OverlayFeatureSchema,OverlayLayerSchema} from './rockdev-overlays.js';
import {DiscoveryArtifactSchema} from './rockdev-discovery-learning.js';

export const CoordinateContextRequestSchema=z.object({
  coordinate:z.tuple([z.number().min(-180).max(180),z.number().min(-90).max(90)]),
}).strict();
export const IcnfReleaseSourceSchema=z.object({sourceId:UuidSchema,snapshotId:UuidSchema,key:z.string(),title:z.string(),
  acquiredAt:IsoDateTimeSchema,sourceUrl:z.string().url(),sourceDate:z.string().nullable(),featureCount:z.number().int().nonnegative()}).strict();
export const IcnfOverlayCatalogSchema=z.object({schemaVersion:z.literal(1),layer:OverlayLayerSchema,
  processingVersion:z.union([z.literal(1),z.literal(2)]),sources:z.array(IcnfReleaseSourceSchema).max(18),expectedSources:z.number().int().min(0).max(18)}).strict();
export const IcnfIdentifyRequestSchema=CoordinateContextRequestSchema.extend({releaseId:UuidSchema.optional(),cursor:z.string().max(1000).optional()}).strict();
export const IcnfIdentifyResponseSchema=z.object({schemaVersion:z.literal(1),releaseId:UuidSchema.nullable(),
  status:z.enum(['READY','STALE','UNAVAILABLE']),sources:z.array(IcnfReleaseSourceSchema).max(18),expectedSources:z.number().int().min(0).max(18),
  items:z.array(OverlayFeatureSchema).max(50),nextCursor:z.string().nullable()}).strict();
export type IcnfIdentifyResponse=z.infer<typeof IcnfIdentifyResponseSchema>;

export const LAND_SOURCES=[
  {key:'cos2025',title:'DGT COS2025v1 · Série 2',edition:'COS2025v1-S2',
    url:'https://geo2.dgterritorio.gov.pt/cos/S2/COS2025/COS2025v1-S2-gpkg.zip',
    metadataUrl:'https://geo2.dgterritorio.gov.pt/cos/ET/COS-Serie2-EspecificacoesTecnicas.pdf',crs:'EPSG:3763'},
  {key:'ifap-baldios2025',title:'IFAP iSIP Baldios 2025',edition:'2025',
    url:'https://www.ifap.pt/isip/ows/resources/2025/Baldios.gpkg',metadataUrl:'https://www.ifap.pt/isip/ows/',crs:'EPSG:4326'},
] as const;
export const LandSourceKeySchema=z.enum(['cos2025','ifap-baldios2025']);
export const LandReleaseSchema=z.object({schemaVersion:z.literal(1),id:UuidSchema,sourceKey:LandSourceKeySchema,
  edition:z.string(),sourceUrl:z.string().url(),sourceCrs:z.string(),acquiredAt:IsoDateTimeSchema,
  compilerSha256:Sha256Schema,featureCount:z.number().int().positive(),partCount:z.number().int().positive(),
  artifact:DiscoveryArtifactSchema,sourceEvidence:DiscoveryArtifactSchema}).strict();
export type LandRelease=z.infer<typeof LandReleaseSchema>;
export const LandRecordSchema=z.object({source:z.string(),featureId:z.string(),releaseId:UuidSchema,acquiredAt:IsoDateTimeSchema,
  sourceUrl:z.string().url(),properties:z.record(z.unknown())}).strict();
export type LandRecord=z.infer<typeof LandRecordSchema>;
export const OwnershipCategorySchema=z.enum(['COMMUNAL','STATE','MUNICIPAL','OTHER_INSTITUTIONAL','PRIVATE_VERIFIED','UNKNOWN','CONFLICTING']);
export type OwnershipCategory=z.infer<typeof OwnershipCategorySchema>;
export const ContextAvailabilitySchema=z.enum(['READY','STALE','NO_MATCH','UNAVAILABLE']);
export const LandContextRequestSchema=CoordinateContextRequestSchema.extend({section:z.enum(['classification','ownership']).optional()}).strict();
export const LandContextResponseSchema=z.object({schemaVersion:z.literal(1),
  classification:z.object({status:ContextAvailabilitySchema,records:z.array(LandRecordSchema).max(100),
    estimate:z.enum(['LIKELY','NOT_INDICATED','UNCERTAIN']),ruleVersion:z.literal(1),message:z.string().nullable()}).strict(),
  ownership:z.object({status:ContextAvailabilitySchema,category:OwnershipCategorySchema,
    evidence:z.array(LandRecordSchema.extend({category:OwnershipCategorySchema,rawValue:z.string().nullable()}).strict()).max(150),
    message:z.string().nullable()}).strict(),
}).strict();
export type LandContextResponse=z.infer<typeof LandContextResponseSchema>;
export const CadastralContextSchema=z.object({schemaVersion:z.literal(1),status:ContextAvailabilitySchema,
  observedAt:IsoDateTimeSchema,sourceUrl:z.string().url(),viewerUrl:z.string().url(),message:z.string().nullable(),
  parcels:z.array(z.object({reference:z.string(),properties:z.record(z.unknown())}).strict()).max(100)}).strict();
export type CadastralContext=z.infer<typeof CadastralContextSchema>;
export const LandDatasetStatusSchema=z.object({schemaVersion:z.literal(1),sources:z.array(z.object({
  key:LandSourceKeySchema,title:z.string(),edition:z.string(),enabled:z.boolean(),
  state:z.enum(['PENDING','BUILDING','READY','STALE','FAILED','UNCONFIGURED']),failure:z.string().nullable(),
  release:LandReleaseSchema.nullable(),nextRefreshAt:IsoDateTimeSchema.nullable(),
}).strict()).max(2)}).strict();
