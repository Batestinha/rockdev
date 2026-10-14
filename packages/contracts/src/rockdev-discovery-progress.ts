import {z} from 'zod';
import {IsoDateTimeSchema,UuidSchema} from './common.js';
import {PriorityCellStateSchema,PriorityCellStatusSchema,PriorityExplanationSchema} from './rockdev-discovery-priority.js';
import {RockdevGeoJsonAreaSchema} from './rockdev-map.js';

export const DiscoveryStageSchema=z.enum(['AWAITING_DATA','DOWNLOADING','VALIDATING','PREPARING','QUEUED','SCANNING','WAITING_PUBLICATION','PUBLISHING','READY','PARTIAL','SCANNED','SKIPPED','NO_COVERAGE']);
export const DiscoveryWorkerProgressSchema=z.object({
  stage:z.enum(['STARTING','PRIORITY_GRID','PRIORITY_RULES','READING_INPUTS','PREPARING_LIDAR','DECODING_POINTS','CHECKPOINTING','RESOURCE_WAIT','PREPARING_IMAGERY','GEOMETRY','LIDAR_MODEL','VISUAL_MODEL','REVIEW_SCENES','REGISTERING','MAP_LAYERS','TRAINING','EVALUATING','SAVING_RESULTS']),
  completedSteps:z.number().int().min(0).max(1000000),totalSteps:z.number().int().min(1).max(1000000),
}).strict().refine(p=>p.completedSteps<=p.totalSteps,'Completed steps cannot exceed planned steps');
export type DiscoveryWorkerProgress=z.infer<typeof DiscoveryWorkerProgressSchema>;
export const DiscoveryPriorityBatchSchema=z.object({revision:z.number().int().positive(),total:z.number().int().nonnegative(),
  evaluated:z.number().int().nonnegative(),complete:z.boolean(),progress:DiscoveryWorkerProgressSchema}).strict()
  .refine(v=>v.evaluated<=v.total&&(!v.complete||v.evaluated===v.total));
export const DiscoveryDownloadPhaseSchema=z.enum(['QUEUED','DISCOVERING','WAITING_FOR_WORKER','DOWNLOADING','VALIDATING','WAITING_FOR_REGISTRATION','REGISTERING','READY','NO_DATA','RETRYING','NEEDS_ATTENTION','PAUSED']);
export const DiscoveryDownloadsSchema=z.object({
  status:z.enum(['QUEUED','DISCOVERING','DOWNLOADING','VALIDATING','REGISTERING','WAITING_FOR_REGISTRATION','WAITING_FOR_PROCESSING','RETRYING','NEEDS_ATTENTION','PAUSED','DISABLED','IDLE']),
  queuedAreas:z.number().int().nonnegative(),processingBacklog:z.number().int().nonnegative(),backlogLimit:z.number().int().positive().nullable(),
  lastActivityAt:IsoDateTimeSchema.nullable(),recent:z.array(z.object({
    cellId:UuidSchema,jobId:UuidSchema.nullable(),phase:DiscoveryDownloadPhaseSchema,center:z.tuple([z.number(),z.number()]),
    totalFiles:z.number().int().nonnegative(),validatedFiles:z.number().int().nonnegative(),publishedFiles:z.number().int().nonnegative(),
    totalBytes:z.number().nonnegative(),validatedBytes:z.number().nonnegative(),startedAt:IsoDateTimeSchema.nullable(),
    // Legacy name: this is an unexpired claim with a transfer report, not proof
    // of a currently running host process. Present it with heartbeatAt.
    lastActivityAt:IsoDateTimeSchema,completedAt:IsoDateTimeSchema.nullable(),heartbeatAt:IsoDateTimeSchema.nullable(),workerAlive:z.boolean(),
    failureCode:z.string().max(128).nullable(),retryAt:IsoDateTimeSchema.nullable(),
    currentFile:z.object({ordinal:z.number().int().nonnegative(),collection:z.string().max(255),name:z.string().max(255),
      expectedBytes:z.number().nonnegative(),state:z.enum(['DOWNLOADING','VALIDATING','PUBLISHING'])}).strict().nullable().default(null),
  }).strict()).max(10),
}).strict();
export const DiscoveryWorkCountsSchema=z.object({total:z.number().int().nonnegative(),queued:z.number().int().nonnegative(),
  running:z.number().int().nonnegative(),completed:z.number().int().nonnegative(),retrying:z.number().int().nonnegative(),skipped:z.number().int().nonnegative().default(0),unavailable:z.number().int().nonnegative().default(0)}).strict();
export const DiscoverySourceCoverageSchema=z.object({
  measuredAreaSquareMetres:z.number().nonnegative(),
  validAreaSquareMetres:z.number().nonnegative().nullable(),
  processedAreaSquareMetres:z.number().nonnegative().nullable(),
  sourceRevisions:z.array(z.string().regex(/^[a-f0-9]{64}$/u)).max(32),sourcesTruncated:z.boolean(),
}).strict();
export const DiscoveryScanCoveragePropertiesSchema=z.object({id:z.string().min(1).max(160),stage:DiscoveryStageSchema,
  awaitingData:z.boolean().default(false),
  publications:z.object({lidar:z.object({pending:z.number().int().nonnegative(),running:z.number().int().nonnegative()}),imagery:z.object({pending:z.number().int().nonnegative(),running:z.number().int().nonnegative()})}).default({lidar:{pending:0,running:0},imagery:{pending:0,running:0}}),
  paused:z.boolean(),retrying:z.number().int().nonnegative(),needsAttention:z.number().int().nonnegative(),
  updating:z.boolean(),areas:z.number().int().nonnegative(),scans:DiscoveryWorkCountsSchema,
  lidar:DiscoveryWorkCountsSchema,imagery:DiscoveryWorkCountsSchema,
  lastCompletedAt:IsoDateTimeSchema.nullable(),retryAt:IsoDateTimeSchema.nullable(),failureCode:z.string().max(128).nullable(),
  center:z.tuple([z.number(),z.number()]),cellAreaSquareMetres:z.number().positive(),
  sourceCoverage:z.object({lidar:DiscoverySourceCoverageSchema,imagery:DiscoverySourceCoverageSchema}).strict(),
}).strict();
const WorkSchema=z.object({id:UuidSchema,kind:z.enum(['SCAN','REGISTER_SOURCE','TRAIN','EVALUATE','DOWNLOAD','PUBLISH_MAP_LAYERS','PUBLISH_IMAGERY_OVERVIEW','REFRESH_PRIORITIES']),
  modality:z.enum(['LIDAR','VISUAL']).nullable(),stage:DiscoveryStageSchema,priority:PriorityExplanationSchema.optional(),
  center:z.tuple([z.number(),z.number()]).nullable(),completedAt:IsoDateTimeSchema.nullable(),
  retryAt:IsoDateTimeSchema.nullable(),failureCode:z.string().max(128).nullable(),attempts:z.number().int().nonnegative(),
  checkpointAt:IsoDateTimeSchema.nullable(),paused:z.boolean(),
  activity:z.object({progress:DiscoveryWorkerProgressSchema.nullable(),reportedAt:IsoDateTimeSchema.nullable(),
    sourceId:z.string().max(255).nullable(),files:z.array(z.string().max(255)).max(16),filesTruncated:z.boolean()}).strict().optional(),
}).strict();
const DiscoveryProgressFields={
  automaticScanning:z.boolean().default(true),
  manualCells:z.array(z.object({x:z.number().int(),y:z.number().int(),state:PriorityCellStateSchema,status:PriorityCellStatusSchema.optional(),
    reason:z.string().max(128).nullable(),center:z.tuple([z.number(),z.number()])}).strict()).max(100).default([]),
  generatedAt:IsoDateTimeSchema,paused:z.boolean(),priority:z.number().int().min(0).max(100),scans:DiscoveryWorkCountsSchema,lidar:DiscoveryWorkCountsSchema,imagery:DiscoveryWorkCountsSchema,
  acquisition:z.object({total:z.number().int().nonnegative(),awaiting:z.number().int().nonnegative(),downloading:z.number().int().nonnegative(),
    validating:z.number().int().nonnegative().default(0),
    preparing:z.number().int().nonnegative(),registered:z.number().int().nonnegative(),unavailable:z.number().int().nonnegative(),
    retrying:z.number().int().nonnegative(),needsAttention:z.number().int().nonnegative()}).strict(),
  lastProgressAt:IsoDateTimeSchema.nullable(),resultsRevision:z.string().max(160),
  active:z.array(WorkSchema).max(8),recent:z.array(WorkSchema).max(20),problems:z.array(WorkSchema).max(20),
  plans:z.array(z.object({id:UuidSchema,failed:z.number().int().nonnegative()})).max(10),
  downloads:DiscoveryDownloadsSchema.optional(),
};
const DiscoveryProgressV5Schema=z.object({schemaVersion:z.literal(5),contract:z.literal('topomare.rockdev.discovery-progress.v5'),
  automaticProgressionPaused:z.boolean().default(false),...DiscoveryProgressFields}).strict();
const DiscoveryProgressV6Schema=z.object({schemaVersion:z.literal(6),contract:z.literal('topomare.rockdev.discovery-progress.v6'),
  automaticProgressionPaused:z.boolean(),...DiscoveryProgressFields}).strict();
const RevisionWorkSchema=WorkSchema.extend({scannerRevision:z.string().regex(/^[a-z0-9:_-]{1,100}$/u).nullable()});
export const DiscoveryProgressV7Schema=DiscoveryProgressV6Schema.extend({
  schemaVersion:z.literal(7),contract:z.literal('topomare.rockdev.discovery-progress.v7'),
  scannerRevision:z.string().regex(/^[a-z0-9:_-]{1,100}$/u).nullable(),
  active:z.array(RevisionWorkSchema).max(8),recent:z.array(RevisionWorkSchema).max(20),problems:z.array(RevisionWorkSchema).max(20),
  history:z.object({scans:DiscoveryWorkCountsSchema,recent:z.array(RevisionWorkSchema).max(20)}).strict(),
});
export const DiscoveryProgressQuerySchema=z.object({detailContract:z.literal('7').optional()}).strict();
export const DiscoveryProgressSchema=z.discriminatedUnion('schemaVersion',[DiscoveryProgressV5Schema,DiscoveryProgressV6Schema,DiscoveryProgressV7Schema]);
export const DiscoveryCoverageQuerySchema=z.object({west:z.coerce.number().min(-180).max(180),south:z.coerce.number().min(-85).max(85),
  east:z.coerce.number().min(-180).max(180),north:z.coerce.number().min(-85).max(85),zoom:z.coerce.number().min(0).max(24),detailContract:z.literal('8').optional()})
  .strict().refine(v=>v.east>v.west&&v.north>v.south&&v.east-v.west<=30&&v.north-v.south<=30,'Choose a bounded map view');
export const DiscoveryScanCoverageV7Schema=z.object({schemaVersion:z.literal(7),contract:z.literal('topomare.rockdev.discovery-coverage.v7'),
  generatedAt:IsoDateTimeSchema,cellSizeMetres:z.number().positive(),aggregated:z.boolean(),
  summaryScope:z.literal('VISIBLE_CELLS'),
  summary:DiscoveryScanCoveragePropertiesSchema.nullable(),
  features:z.array(z.object({type:z.literal('Feature'),id:z.string(),geometry:RockdevGeoJsonAreaSchema,
    properties:DiscoveryScanCoveragePropertiesSchema}).strict()).max(500),
}).strict();
const DiscoveryRevisionCoveragePropertiesSchema=DiscoveryScanCoveragePropertiesSchema.extend({
  stage:z.union([DiscoveryStageSchema,z.literal('NOT_SCANNED')]),
});
export const DiscoveryScanCoverageV8Schema=DiscoveryScanCoverageV7Schema.extend({
  schemaVersion:z.literal(8),contract:z.literal('topomare.rockdev.discovery-coverage.v8'),
  scannerRevision:z.string().regex(/^[a-z0-9:_-]{1,100}$/u).nullable(),
  summary:DiscoveryRevisionCoveragePropertiesSchema.nullable(),
  features:z.array(z.object({type:z.literal('Feature'),id:z.string(),geometry:RockdevGeoJsonAreaSchema,
    properties:DiscoveryRevisionCoveragePropertiesSchema}).strict()).max(500),
});
// Immutable downloaded packs retain v7; live readers negotiate revision-aware v8.
export const DiscoveryScanCoverageSchema=z.discriminatedUnion('schemaVersion',[DiscoveryScanCoverageV7Schema,DiscoveryScanCoverageV8Schema]);
export type DiscoveryProgress=z.infer<typeof DiscoveryProgressSchema>;
export type DiscoveryScanCoverage=z.infer<typeof DiscoveryScanCoverageSchema>;
export type DiscoveryScanCoverageProperties=z.infer<typeof DiscoveryRevisionCoveragePropertiesSchema>;
export type DiscoverySourceCoverage=z.infer<typeof DiscoverySourceCoverageSchema>;
export type DiscoveryCoverageMode='COMBINED'|'LIDAR'|'VISUAL';

export function discoveryCoverageStage(area:DiscoveryScanCoverageProperties,mode:DiscoveryCoverageMode='COMBINED') {
  const modes=mode==='COMBINED'?['lidar','imagery'] as const:mode==='LIDAR'?['lidar'] as const:['imagery'] as const;
  const counts=modes.map(key=>area[key]),sources=modes.map(key=>area.sourceCoverage[key]);
  // New input transfers remain visible even when an earlier source was processed.
  if(area.stage==='DOWNLOADING'||area.stage==='VALIDATING')return area.stage;
  if(modes.some(key=>area.publications?.[key].running>0))return 'PUBLISHING' as const;
  if(counts.some(v=>v.running>0))return 'SCANNING' as const;
  if(modes.some(key=>area.publications?.[key].pending>0))return 'WAITING_PUBLICATION' as const;
  const complete=sources.every(v=>v.measuredAreaSquareMetres>=area.cellAreaSquareMetres-0.01&&
    v.validAreaSquareMetres!==null&&v.validAreaSquareMetres>=area.cellAreaSquareMetres-0.01&&v.processedAreaSquareMetres!==null&&
    v.processedAreaSquareMetres>=area.cellAreaSquareMetres-0.01);
  const pending=counts.some(v=>v.queued>0||v.retrying>0);
  const finished=counts.every(v=>v.total===v.completed+v.skipped+v.unavailable);
  const measured=sources.filter((v,i)=>v.measuredAreaSquareMetres>0||counts[i]!.total>0);
  const measuredCell=measured.length>0&&measured.every(v=>v.measuredAreaSquareMetres>=area.cellAreaSquareMetres-0.01);
  if(!pending&&!area.awaitingData&&finished&&measuredCell&&counts.some(v=>v.completed>0)&&sources.some(v=>(v.processedAreaSquareMetres??0)>0))return 'READY' as const;
  // Native point counts do not imply a valid raster area. A complete scan
  // with retained point measurements reports scanned coverage explicitly.
  if(!pending&&!area.awaitingData&&finished&&measuredCell&&counts.some(v=>v.completed>0)&&sources.some(v=>v.measuredAreaSquareMetres>0&&v.validAreaSquareMetres===null))return 'SCANNED' as const;
  if(complete&&!pending&&!area.awaitingData)return 'READY' as const;
  if(!pending&&sources.every(v=>v.measuredAreaSquareMetres>=area.cellAreaSquareMetres-0.01&&v.validAreaSquareMetres===0))return 'NO_COVERAGE' as const;
  if(counts.some(v=>v.completed>0)||sources.some(v=>(v.processedAreaSquareMetres??0)>0))return 'PARTIAL' as const;
  if(pending)return 'QUEUED' as const;
  if(counts.some(v=>v.skipped>0)&&counts.every(v=>v.total===v.skipped))return 'SKIPPED' as const;
  if(area.stage==='NOT_SCANNED'||area.stage==='PREPARING')return area.stage;
  if(area.stage==='NO_COVERAGE')return area.stage;
  return 'AWAITING_DATA' as const;
}
