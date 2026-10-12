import {z} from 'zod';
import {IsoDateTimeSchema,NonEmptyIdentifierSchema,Sha256Schema,UuidSchema} from './common.js';
import {PriorityCellSchema} from './rockdev-discovery-priority.js';
import {RockdevGeoJsonAreaSchema} from './rockdev-map.js';
import {OverlayObjectRefSchema} from './rockdev-overlays.js';

const SourceKeySchema=NonEmptyIdentifierSchema.refine(value=>value.length<=120,'Source keys have at most 120 characters');
const FeatureKeySchema=z.string().trim().min(1).max(500);
// Source geometry is not a hand-drawn map shape. Detailed administrative
// boundaries may exceed the drawing editor's 20,000-vertex ring limit. HTTP
// and snapshot byte budgets remain independent resource bounds.
const SourcePositionSchema=z.tuple([z.number().min(-180).max(180),z.number().min(-90).max(90)]);
const SourceRingSchema=z.array(SourcePositionSchema).min(4).max(2_000_000)
  .refine(ring=>ring[0]![0]===ring.at(-1)![0]&&ring[0]![1]===ring.at(-1)![1],'Source rings must be closed');
const SourcePolygonSchema=z.array(SourceRingSchema).min(1);
export const ScanningSourceGeometrySchema=z.discriminatedUnion('type',[
  z.object({type:z.literal('Point'),coordinates:SourcePositionSchema}).strict(),
  z.object({type:z.literal('Polygon'),coordinates:SourcePolygonSchema}).strict(),
  z.object({type:z.literal('MultiPolygon'),coordinates:z.array(SourcePolygonSchema).min(1)}).strict(),
]);
const SourcePageSchema=z.object({url:z.string().url().max(4000),sha256:Sha256Schema,byteSize:z.number().int().nonnegative()}).strict();
export const ScanningSourceAcquisitionSchema=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('HTTP'),pages:z.array(SourcePageSchema).min(1).max(10_000),metadata:z.record(z.unknown()).optional()}).strict(),
  z.object({kind:z.literal('FILE'),name:z.string().min(1).max(500),byteSize:z.number().int().nonnegative(),sha256:Sha256Schema}).strict(),
]);

/**
 * Adapter keys are capabilities installed by an ingestion worker, not a list
 * of Portuguese datasets. A deployment may register any structured-file or
 * live-service adapter without changing this contract.
 */
export const ScanningSourceAdapterSchema=z.object({
  key:SourceKeySchema,
  kind:z.enum(['STRUCTURED_FILE','LIVE_SERVICE']),
  config:z.record(z.unknown()).default({}),
}).strict();

export const ScanningSourcePackageSchema=z.object({
  id:UuidSchema,key:SourceKeySchema,label:z.string().trim().min(1).max(200),
  adapter:ScanningSourceAdapterSchema,refreshDays:z.number().int().min(1).max(3650),enabled:z.boolean(),
  revision:z.number().int().positive(),activeSnapshotId:UuidSchema.nullable(),
  lastCompleteAt:IsoDateTimeSchema.nullable(),nextRefreshAt:IsoDateTimeSchema.nullable(),
  refreshState:z.enum(['CURRENT','DUE','PENDING','FAILED','NEVER']),
  pendingSnapshotId:UuidSchema.nullable(),
}).strict();

export const ScanningSourceSnapshotSchema=z.object({
  id:UuidSchema,sourceId:UuidSchema,state:z.enum(['PENDING','COMPLETE','FAILED']),
  acquiredAt:IsoDateTimeSchema,completedAt:IsoDateTimeSchema.nullable(),sha256:Sha256Schema.nullable(),
  sourceVersion:z.string().trim().min(1).max(500).nullable(),featureCount:z.number().int().nonnegative(),
  failure:z.string().max(2000).nullable(),
  sourceRevision:z.number().int().positive().nullable(),adapter:ScanningSourceAdapterSchema.nullable(),
  acquisition:ScanningSourceAcquisitionSchema.nullable(),normalizedSha256:Sha256Schema.nullable(),
}).strict();

export const ScanningSourceFeatureSchema=z.object({
  key:FeatureKeySchema,name:z.string().trim().min(1).max(500),properties:z.record(z.unknown()),
}).strict();

export const ScanningSourceAdapterCapabilitySchema=z.object({
  key:SourceKeySchema,label:z.string().min(1),kind:z.enum(['STRUCTURED_FILE','LIVE_SERVICE']),mode:z.enum(['UPLOAD','HTTP']),
  fields:z.array(z.object({key:z.string().min(1),label:z.string().min(1),format:z.enum(['TEXT','URL']),required:z.boolean()}).strict()),
}).strict();
export const ScanningSourceListSchema=z.object({schemaVersion:z.literal(1),sources:z.array(ScanningSourcePackageSchema),
  adapters:z.array(ScanningSourceAdapterCapabilitySchema)}).strict();
export const ScanningSourceFeatureListSchema=z.object({
  schemaVersion:z.literal(1),snapshot:ScanningSourceSnapshotSchema,items:z.array(ScanningSourceFeatureSchema),
  nextCursor:FeatureKeySchema.nullable(),
}).strict();

export const ScanningSourceConfigureRequestSchema=z.object({
  requestId:UuidSchema,expectedRevision:z.number().int().nonnegative(),id:UuidSchema,key:SourceKeySchema,
  label:z.string().trim().min(1).max(200),adapter:ScanningSourceAdapterSchema,
  refreshDays:z.number().int().min(1).max(3650).default(30),enabled:z.boolean().default(true),
}).strict();

export const ScanningSourceRefreshRequestSchema=z.object({
  requestId:UuidSchema,sourceId:UuidSchema,expectedRevision:z.number().int().positive(),reason:z.enum(['ON_DEMAND','SCHEDULED']),
}).strict();

export const ScanningSourceImportFeatureSchema=z.object({
  id:FeatureKeySchema,name:z.string().trim().min(1).max(500),geometry:ScanningSourceGeometrySchema,
  properties:z.record(z.unknown()).default({}),
}).strict();
export const ScanningSourceRefreshCompleteRequestSchema=z.object({
  requestId:UuidSchema,snapshotId:UuidSchema,sourceVersion:z.string().trim().min(1).max(500).nullable().default(null),
  acquiredAt:IsoDateTimeSchema,sha256:Sha256Schema,features:z.array(ScanningSourceImportFeatureSchema),
  acquisition:ScanningSourceAcquisitionSchema,claimToken:UuidSchema.optional(),
  staged:z.object({featureCount:z.number().int().nonnegative(),normalizedSha256:Sha256Schema}).strict().optional(),
}).strict().refine(value=>new Set(value.features.map(feature=>feature.id)).size===value.features.length,'Feature IDs must be unique within a snapshot')
  .refine(value=>!value.staged||(!!value.claimToken&&!value.features.length),'Staged completion requires a worker claim and no inline features');
export const ScanningSourceRefreshFailRequestSchema=z.object({
  requestId:UuidSchema,snapshotId:UuidSchema,failure:z.string().trim().min(1).max(2000),
  claimToken:UuidSchema.optional(),
}).strict();

export const ScanningSelectionFiltersSchema=z.object({geology:z.boolean().default(true),settlements:z.boolean().default(true)}).strict();
// Historical records retain their original flags. New commands cannot opt out
// of the server's mandatory exclusion policy.
export const MandatoryScanningFiltersSchema=z.object({
  geology:z.boolean().refine(value=>value,'Geology exclusion is mandatory; disabling legacy flags is no longer supported').default(true),
  settlements:z.boolean().refine(value=>value,'Settlement exclusion is mandatory; disabling legacy flags is no longer supported').default(true),
}).strict();
export const ScanningSelectionStateSchema=z.enum(['DRAFT','QUEUED','PAUSED','CANCELLED','COMPLETED']);
export const ScanningSelectionSchema=z.object({
  id:UuidSchema,name:z.string().trim().min(1).max(200),kind:z.enum(['FRESH','MAINTENANCE']),
  state:ScanningSelectionStateSchema,filters:ScanningSelectionFiltersSchema,pauseAfterCompletion:z.boolean(),
  revision:z.number().int().positive(),queuePosition:z.number().int().nonnegative().nullable(),
  cellCount:z.number().int().nonnegative(),resolvedCount:z.number().int().nonnegative(),
  preparedCount:z.number().int().nonnegative(),preparing:z.boolean(),
  sourceCount:z.number().int().nonnegative(),featureCount:z.number().int().nonnegative(),
  createdAt:IsoDateTimeSchema,updatedAt:IsoDateTimeSchema,completedAt:IsoDateTimeSchema.nullable(),
  activeBatchId:UuidSchema.nullable(),
}).strict();
export const ScanningSelectionListSchema=z.object({
  schemaVersion:z.literal(2),queueGeneration:z.number().int().nonnegative(),queuePaused:z.boolean(),
  items:z.array(ScanningSelectionSchema),nextCursor:UuidSchema.nullable(),
}).strict();

const SelectionMutationBase={requestId:UuidSchema,selectionId:UuidSchema,expectedRevision:z.number().int().positive()};
export const ScanningSelectionCommandSchema=z.discriminatedUnion('action',[
  z.object({action:z.literal('CREATE'),requestId:UuidSchema,selectionId:UuidSchema,name:z.string().trim().min(1).max(200),
    kind:z.enum(['FRESH','MAINTENANCE']).default('FRESH'),filters:MandatoryScanningFiltersSchema.default({geology:true,settlements:true}),
    pauseAfterCompletion:z.boolean().default(false)}).strict(),
  z.object({...SelectionMutationBase,action:z.literal('UPDATE'),name:z.string().trim().min(1).max(200).optional(),
    filters:MandatoryScanningFiltersSchema.optional(),pauseAfterCompletion:z.boolean().optional()}).strict(),
  z.object({...SelectionMutationBase,action:z.literal('ADD_CELLS'),cells:z.array(PriorityCellSchema).min(1)}).strict(),
  z.object({...SelectionMutationBase,action:z.literal('REMOVE_CELLS'),cells:z.array(PriorityCellSchema).min(1)}).strict(),
  z.object({...SelectionMutationBase,action:z.literal('REPLACE_CELLS'),cells:z.array(PriorityCellSchema),
    name:z.string().trim().min(1).max(200).optional(),filters:MandatoryScanningFiltersSchema.optional(),
    pauseAfterCompletion:z.boolean().optional()}).strict(),
  z.object({...SelectionMutationBase,action:z.literal('ADD_GEOMETRY'),geometry:RockdevGeoJsonAreaSchema}).strict(),
  z.object({...SelectionMutationBase,action:z.literal('ADD_OBJECTS'),objects:z.array(OverlayObjectRefSchema).min(1).max(32)}).strict(),
  z.object({...SelectionMutationBase,action:z.literal('ADD_SOURCE'),snapshotId:UuidSchema,
    featureIds:z.array(FeatureKeySchema).min(1).optional()}).strict(),
  z.object({...SelectionMutationBase,action:z.literal('REMOVE_SOURCE'),snapshotId:UuidSchema}).strict(),
  z.object({...SelectionMutationBase,action:z.enum(['QUEUE','PAUSE','RESUME','CANCEL'])}).strict(),
]);

export const ScanningSelectionOrderRequestSchema=z.object({
  requestId:UuidSchema,expectedGeneration:z.number().int().nonnegative(),selectionIds:z.array(UuidSchema),
}).strict().refine(value=>new Set(value.selectionIds).size===value.selectionIds.length,'Choose each queued selection once');

export const ScanningSelectionQueueControlRequestSchema=z.object({
  requestId:UuidSchema,expectedGeneration:z.number().int().nonnegative(),paused:z.boolean(),
}).strict();

export const ScanningSelectionCellPageSchema=z.object({
  schemaVersion:z.literal(2),selectionId:UuidSchema,revision:z.number().int().positive(),total:z.number().int().nonnegative(),
  items:z.array(PriorityCellSchema.extend({state:z.enum(['DRAFT','PENDING','SCANNED','SKIPPED','UNAVAILABLE','BLOCKED']),
    geometry:RockdevGeoJsonAreaSchema})),nextCursor:z.string().nullable(),
}).strict();

export const ScanningSelectionMutationResponseSchema=z.object({
  selection:ScanningSelectionSchema,queueGeneration:z.number().int().nonnegative(),
}).strict();

export type ScanningSourcePackage=z.infer<typeof ScanningSourcePackageSchema>;
export type ScanningSelection=z.infer<typeof ScanningSelectionSchema>;
export type ScanningSelectionCommand=z.infer<typeof ScanningSelectionCommandSchema>;
