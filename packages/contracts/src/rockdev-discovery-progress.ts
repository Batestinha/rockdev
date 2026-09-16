import {z} from 'zod';
import {IsoDateTimeSchema,UuidSchema} from './common.js';
import {RockdevGeoJsonAreaSchema} from './rockdev-map.js';

export const DiscoveryStageSchema=z.enum(['AWAITING_DATA','DOWNLOADING','PREPARING','QUEUED','SCANNING','PARTIAL','SCANNED','SKIPPED','NO_COVERAGE']);
export const DiscoveryWorkCountsSchema=z.object({total:z.number().int().nonnegative(),queued:z.number().int().nonnegative(),
  running:z.number().int().nonnegative(),completed:z.number().int().nonnegative(),retrying:z.number().int().nonnegative(),skipped:z.number().int().nonnegative().default(0),unavailable:z.number().int().nonnegative().default(0)}).strict();
export const DiscoveryCoveragePropertiesSchema=z.object({id:z.string().min(1).max(160),stage:DiscoveryStageSchema,
  paused:z.boolean(),retrying:z.number().int().nonnegative(),needsAttention:z.number().int().nonnegative(),
  updating:z.boolean(),areas:z.number().int().nonnegative(),scans:DiscoveryWorkCountsSchema,
  lidar:DiscoveryWorkCountsSchema,imagery:DiscoveryWorkCountsSchema,
  lastCompletedAt:IsoDateTimeSchema.nullable(),retryAt:IsoDateTimeSchema.nullable(),failureCode:z.string().max(128).nullable(),
  candidateCount:z.number().int().nonnegative(),center:z.tuple([z.number(),z.number()]),
}).strict();
const WorkSchema=z.object({id:UuidSchema,kind:z.enum(['SCAN','REGISTER_SOURCE','TRAIN','EVALUATE','DOWNLOAD']),
  modality:z.enum(['LIDAR','VISUAL']).nullable(),stage:DiscoveryStageSchema,
  center:z.tuple([z.number(),z.number()]).nullable(),completedAt:IsoDateTimeSchema.nullable(),
  retryAt:IsoDateTimeSchema.nullable(),failureCode:z.string().max(128).nullable(),attempts:z.number().int().nonnegative(),
  checkpointAt:IsoDateTimeSchema.nullable(),paused:z.boolean()}).strict();
export const DiscoveryProgressSchema=z.object({schemaVersion:z.literal(5),contract:z.literal('topomare.rockdev.discovery-progress.v5'),
  automaticScanning:z.boolean().default(true),
  manualCells:z.array(z.object({x:z.number().int(),y:z.number().int(),state:z.enum(['WAITING_DATA','QUEUED','RUNNING','COMPLETED','SKIPPED','NO_DATA','NEEDS_ATTENTION']),
    reason:z.string().max(128).nullable(),center:z.tuple([z.number(),z.number()])}).strict()).max(100).default([]),
  generatedAt:IsoDateTimeSchema,paused:z.boolean(),priority:z.number().int().min(0).max(100),scans:DiscoveryWorkCountsSchema,lidar:DiscoveryWorkCountsSchema,imagery:DiscoveryWorkCountsSchema,
  acquisition:z.object({total:z.number().int().nonnegative(),awaiting:z.number().int().nonnegative(),downloading:z.number().int().nonnegative(),
    preparing:z.number().int().nonnegative(),registered:z.number().int().nonnegative(),unavailable:z.number().int().nonnegative(),
    retrying:z.number().int().nonnegative(),needsAttention:z.number().int().nonnegative()}).strict(),
  lastProgressAt:IsoDateTimeSchema.nullable(),resultsRevision:z.string().max(160),
  active:z.array(WorkSchema).max(8),recent:z.array(WorkSchema).max(20),problems:z.array(WorkSchema).max(20),
  plans:z.array(z.object({id:UuidSchema,failed:z.number().int().nonnegative()})).max(10),
}).strict();
export const DiscoveryCoverageQuerySchema=z.object({west:z.coerce.number().min(-180).max(180),south:z.coerce.number().min(-85).max(85),
  east:z.coerce.number().min(-180).max(180),north:z.coerce.number().min(-85).max(85),zoom:z.coerce.number().min(0).max(24)})
  .strict().refine(v=>v.east>v.west&&v.north>v.south&&v.east-v.west<=30&&v.north-v.south<=30,'Choose a bounded map view');
export const DiscoveryCoverageSchema=z.object({schemaVersion:z.literal(5),contract:z.literal('topomare.rockdev.discovery-coverage.v5'),
  generatedAt:IsoDateTimeSchema,cellSizeMetres:z.number().positive(),aggregated:z.boolean(),
  summary:DiscoveryCoveragePropertiesSchema.nullable(),
  features:z.array(z.object({type:z.literal('Feature'),id:z.string(),geometry:RockdevGeoJsonAreaSchema,
    properties:DiscoveryCoveragePropertiesSchema}).strict()).max(500),
}).strict();
export type DiscoveryProgress=z.infer<typeof DiscoveryProgressSchema>;
export type DiscoveryCoverage=z.infer<typeof DiscoveryCoverageSchema>;
export type DiscoveryCoverageProperties=z.infer<typeof DiscoveryCoveragePropertiesSchema>;

// Scan status must be available independently of candidate evaluation. Null
// explicitly means the candidate count was not requested, rather than zero.
export const DiscoveryScanCoveragePropertiesSchema=DiscoveryCoveragePropertiesSchema.extend({candidateCount:z.number().int().nonnegative().nullable()});
export const DiscoveryScanCoverageSchema=DiscoveryCoverageSchema.extend({schemaVersion:z.literal(6),contract:z.literal('topomare.rockdev.discovery-coverage.v6'),
  summary:DiscoveryScanCoveragePropertiesSchema.nullable(),
  features:z.array(z.object({type:z.literal('Feature'),id:z.string(),geometry:RockdevGeoJsonAreaSchema,
    properties:DiscoveryScanCoveragePropertiesSchema}).strict()).max(500),
});
export type DiscoveryScanCoverage=z.infer<typeof DiscoveryScanCoverageSchema>;
export type DiscoveryScanCoverageProperties=z.infer<typeof DiscoveryScanCoveragePropertiesSchema>;
