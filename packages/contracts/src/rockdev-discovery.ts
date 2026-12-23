import {DiscoverySourceKeySchema,ImportedPipelineKeySchema,OpportunitySourceSchema} from './discovery-sources.js';
import {ScannerDetectionEvidenceV1Schema} from './scanner-detectors.js';
import {ScanPolicyCoverageSchema} from './rockdev-scanning-plan.js';
import {ImageryOverviewPayloadSchema,ImageryOverviewReceiptSchema} from './rockdev-imagery-overviews.js';
import {RockdevPlaceLifecycleSchema} from "./rockdev-places.js";
import {DiscoveryAreaFeedbackSchema,DiscoveryRockfallFeedbackSchema} from './rockdev-discovery-feedback.js';
import { MapPublicationPayloadSchema, MapPublicationReceiptSchema } from "./rockdev-map-layers.js";
import { z } from "zod";
import { DiscoveryAreaTypeSchema } from "./discovery-area-types.js";
import { GeoJsonPointSchema, IsoDateTimeSchema, Sha256Schema, UuidSchema } from "./common.js";
import { RockdevGeoJsonPolygonSchema } from "./rockdev-map.js";
import { GeologicalAssessmentSchema, GeologicalGateDecisionSchema } from "./rockdev-geology.js";
import {
  DiscoveryArtifactSchema, DiscoveryEvaluationReceiptSchema,
  DiscoveryLearningSceneSchema, DiscoveryModalitySchema, DiscoveryRasterSourceSchema,
  DiscoveryResourceUsageSchema, DiscoveryScanPayloadSchema,
  DiscoveryTrainingReceiptSchema,
  RetainedDiscoveryTrainingPayloadSchema,RetainedDiscoveryEvaluationPayloadSchema,
} from "./rockdev-discovery-learning.js";

export const DiscoveryKindSchema = z.enum(["BOULDER","CLIFF_TO_APRON","CLIMBING_FEATURE","SCOUTING_AREA","POTENTIAL_CLIFF"]);
export type DiscoveryKind = z.infer<typeof DiscoveryKindSchema>;
export const CandidatePipelineSchema = DiscoverySourceKeySchema;
export type CandidatePipeline = z.infer<typeof CandidatePipelineSchema>;
/** Evidence modality of a candidate; imported records are EXTERNAL. */
export const CandidateModalitySchema = z.enum(["LIDAR", "VISUAL", "EXTERNAL"]);
export const CandidateOriginSchema = z.object({
  pipeline: ImportedPipelineKeySchema, label: z.string().min(1).max(200),
  recordUrl: z.string().url().max(500).nullable(), attribution: z.string().min(1).max(200),
  details: z.record(z.union([z.string().max(300), z.number().finite(), z.boolean()])).refine(v => Object.keys(v).length <= 24),
}).strict();
export type CandidateOrigin = z.infer<typeof CandidateOriginSchema>;
/** One published espeleoPT photograph. The bytes are loaded from Rockdev, not by opening the source site. */
export const CandidateSourcePhotoSchema = z.object({
  role: z.enum(["entrance", "gallery"]),
  id: z.string().regex(/^\d{1,9}$/u),
  caption: z.string().min(1).max(300),
  author: z.string().min(1).max(200).optional(),
}).strict();
/** Fields and photographs copied from a published source record so the panel can show them without leaving Rockdev. */
export const CandidateSourceRecordSchema = z.object({
  fields: z.array(z.object({
    label: z.string().min(1).max(80),
    value: z.string().min(1).max(2000),
  }).strict()).max(40),
  photos: z.array(CandidateSourcePhotoSchema).max(24).default([]),
}).strict();
export type CandidateSourceRecord = z.infer<typeof CandidateSourceRecordSchema>;
export const DiscoveryReviewStatusSchema = z.enum(["UNREVIEWED", ...RockdevPlaceLifecycleSchema.options]);
export const DiscoveryPointMeasurementStatusSchema=z.object({
  contract:z.literal('topomare.rockdev.point-measurement-status.v2'),
  height:z.enum(['ESTIMATED','LOWER_BOUND']),base:z.enum(['MEASURED','UNRESOLVED']),
  extent:z.enum(['RESOLVED','PARTIAL']),attachment:z.enum(['ISOLATED','ATTACHED','UNKNOWN']),
  material:z.enum(['ROCK_SUPPORTED','UNCERTAIN']),
}).strict();
export const DiscoveryMetricsSchema = z.object({
  heightMetres: z.number().finite().nonnegative().nullable(), heightUncertaintyMetres: z.number().finite().nonnegative().nullable(),
  faceSlopeDegrees: z.number().min(0).max(90).nullable(), baseMeanSlopeDegrees: z.number().min(0).max(90).nullable(),
  baseP90SlopeDegrees: z.number().min(0).max(90).nullable(), baseMaxStepMetres: z.number().nonnegative().nullable(),
  prominenceMetres: z.number().nonnegative().nullable(), areaSquareMetres: z.number().positive(),
}).strict();
export const DiscoveryNativeCandidateSchema = z.object({
  stableKey: z.string().min(1).max(255), kind: DiscoveryKindSchema, location: GeoJsonPointSchema,
  footprint: RockdevGeoJsonPolygonSchema, base: RockdevGeoJsonPolygonSchema.nullable(), sourceFace: RockdevGeoJsonPolygonSchema.nullable(),
  metrics: DiscoveryMetricsSchema, score: z.number().min(0).max(1),
  detectionEvidence:ScannerDetectionEvidenceV1Schema.optional(),
  measurementStatus:DiscoveryPointMeasurementStatusSchema.optional(),
  pointEvidence:z.record(z.number().finite()).optional(),
  reasonCodes: z.array(z.string().min(1).max(120)).max(64), reviewFlags: z.array(z.string().min(1).max(120)).max(64),
}).strict();
/** Competing image explanations, not field observations or geological truth. */
export const DiscoveryVisualSurfaceHypothesisSchema = z.object({
  stableKey: z.string().min(1).max(255),
  kind: z.enum(["BUILDING", "ARTIFICIAL_STRUCTURE", "ROAD_SURFACE", "BEACH_FURNITURE", "VEHICLE", "BOAT"]),
  footprint: RockdevGeoJsonPolygonSchema,
  score: z.number().min(0).max(1), rockScore: z.number().min(0).max(1),
  reviewFlags: z.array(z.string().min(1).max(120)).max(64),
}).strict();
export type DiscoveryVisualSurfaceHypothesis = z.infer<typeof DiscoveryVisualSurfaceHypothesisSchema>;
export const DiscoveryNativeRunSchema = z.object({
  schemaVersion: z.literal(1), contract: z.literal("topomare.rockdev.discovery-native-run.v1"),
  modality: DiscoveryModalitySchema.default("LIDAR"),
  engine: z.enum(["POINT_CLOUD_V1", "GEOMETRY", "TERRAIN_FCN", "OWL_VIT", "VISUAL_DETECTOR"]).default("GEOMETRY"),
  sourceEvidence: z.object({ sourceId: z.string().min(1).max(200), sourceSha256: Sha256Schema,
    format:z.literal('LAS_LAZ').optional(),
    crs: z.enum(["EPSG:3763", "EPSG:5014", "EPSG:5015", "EPSG:5016"]), resolutionMetres: z.number().positive(),
    metricBounds: z.tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()]),
    coreBounds: z.tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()]).optional(),
  }).strict(),
  candidates: z.array(DiscoveryNativeCandidateSchema).max(20_000),
  surfaceHypotheses: z.array(DiscoveryVisualSurfaceHypothesisSchema).max(5000).optional(),
  statistics: z.record(z.union([z.number().finite(), z.boolean(), z.string().max(1000), z.null()])),
}).strict();
export type DiscoveryNativeRun = z.infer<typeof DiscoveryNativeRunSchema>;
export const DiscoveryEmptyCellSchema = z.object({
  schemaVersion:z.literal(1),contract:z.literal("topomare.rockdev.discovery-empty-cell.v1"),
  modality:DiscoveryModalitySchema,sourceId:z.string().min(1).max(200),sourceSha256:Sha256Schema,
  crs:z.enum(["EPSG:3763","EPSG:5014","EPSG:5015","EPSG:5016"]),resolutionMetres:z.number().positive(),
  coreBounds:z.tuple([z.number().finite(),z.number().finite(),z.number().finite(),z.number().finite()]),
  sourceSha256s:z.array(Sha256Schema).min(1).max(256),validCorePixels:z.literal(0),policyCoverage:ScanPolicyCoverageSchema.optional(),
}).strict();
/** Native scan measurements remain available after temporary raster bytes are removed. */
export const DiscoveryScanMeasurementSchema=z.object({
  schemaVersion:z.literal(1),contract:z.literal('topomare.rockdev.discovery-scan-measurement.v1'),
  sourceId:z.string().min(1).max(200),sourceSha256:Sha256Schema,rasterSha256:Sha256Schema,
  crs:z.enum(['EPSG:3763','EPSG:5014','EPSG:5015','EPSG:5016']),resolutionMetres:z.number().positive(),
  coreBounds:z.tuple([z.number().finite(),z.number().finite(),z.number().finite(),z.number().finite()]),
  validCorePixels:z.number().int().nonnegative(),totalCorePixels:z.number().int().positive(),
  policyCoverage:ScanPolicyCoverageSchema.optional(),
  terrainStatistics:z.object({meanSlopeDegrees:z.number().min(0).max(90),roughnessMetres:z.number().finite().nonnegative(),validPixels:z.number().int().positive()}).strict().optional(),
}).strict().superRefine((v,c)=>{
  if(v.validCorePixels>v.totalCorePixels||v.terrainStatistics&&v.terrainStatistics.validPixels>v.validCorePixels||
    v.policyCoverage&&v.policyCoverage.eligibleValidCorePixels!==v.validCorePixels)
    c.addIssue({code:'custom',message:'Scan measurements must bind valid native core pixels'});
});
export const DiscoveryPointMeasurementSchema=z.object({
  contract:z.literal('topomare.rockdev.point-cloud-measurement.v1'),sourceId:z.string().min(1).max(200),sourceSha256:Sha256Schema,
  crs:z.enum(['EPSG:3763','EPSG:5014','EPSG:5015','EPSG:5016']),coreBounds:z.tuple([z.number().finite(),z.number().finite(),z.number().finite(),z.number().finite()]),
  maskSha256:Sha256Schema,totalCorePoints:z.number().int().nonnegative().safe(),eligibleCorePoints:z.number().int().nonnegative().safe(),
  excludedCorePoints:z.number().int().nonnegative().safe(),sourceSha256s:z.array(Sha256Schema).min(1).max(200),
  meanPointSpacingMetres:z.number().positive(),windowsCompleted:z.number().int().nonnegative(),windowsTotal:z.number().int().positive(),
  coverage:z.object({contract:z.literal('topomare.rockdev.point-coverage.v1'),maximumSupportEdgeMetres:z.literal(2),minimumSupportPoints:z.literal(10),supportRadiusMetres:z.literal(1.5),contextMarginMetres:z.literal(4),
    assessed:z.object({type:z.literal('MultiPolygon'),coordinates:z.array(z.array(z.array(z.tuple([z.number().finite(),z.number().finite()])).min(4)).min(1)).max(100000)}).strict().nullable(),
    assessedSquareMetres:z.number().finite().nonnegative().max(512*512),
  }).strict().optional(),
}).strict().refine(v=>v.eligibleCorePoints<=v.totalCorePoints&&v.excludedCorePoints<=v.totalCorePoints&&v.windowsCompleted===v.windowsTotal,'Point measurements must describe a complete bounded cell');
export const DiscoveryPointExcerptSchema=z.object({
  stableKey:z.string().min(1).max(255),artifact:DiscoveryArtifactSchema.refine(a=>a.byteSize<=256*1024&&a.mediaType==='application/vnd.topomare.point-cloud+json+gzip','Point excerpt exceeds its byte bound'),
  originalPoints:z.number().int().positive(),retainedPoints:z.number().int().positive(),thinned:z.boolean(),
}).strict().refine(v=>v.retainedPoints<=v.originalPoints&&v.thinned===(v.retainedPoints<v.originalPoints));
export const DiscoveryScanReceiptSchema = z.object({
  schemaVersion: z.literal(1), contract: z.literal("topomare.rockdev.discovery-scan-receipt.v1"),
  status: z.enum(["CHECKPOINT", "COMPLETED", "NO_DATA"]), checkpoint: DiscoveryArtifactSchema.optional(),
  noData:z.array(z.object({evidence:DiscoveryEmptyCellSchema,artifact:DiscoveryArtifactSchema}).strict()).max(2).optional(),
  runs: z.array(DiscoveryNativeRunSchema).max(8), artifacts: z.array(DiscoveryArtifactSchema).max(1000),
  scenes: z.array(z.lazy(()=>DiscoverySceneRegistrationSchema)).max(128).optional(),
  measurements:z.array(z.object({evidence:DiscoveryScanMeasurementSchema,artifact:DiscoveryArtifactSchema}).strict()).max(1).optional(),
  pointMeasurement:z.object({evidence:DiscoveryPointMeasurementSchema,artifact:DiscoveryArtifactSchema}).strict().optional(),
  pointExcerpts:z.array(DiscoveryPointExcerptSchema).max(1000).optional(),
  omittedPointExcerpts:z.array(z.object({stableKey:z.string().min(1).max(255),reason:z.enum(['CELL_BYTE_LIMIT','INSUFFICIENT_POINTS'])}).strict()).max(20_000).optional(),
  imageDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/u), resources: DiscoveryResourceUsageSchema,
}).strict().superRefine((v,ctx)=>{
  if((v.pointExcerpts??[]).reduce((n,e)=>n+e.artifact.byteSize,0)>8*1024**2)ctx.addIssue({code:'custom',message:'Point excerpts exceed the 8 MiB cell budget'});
  if(v.status==="CHECKPOINT"&&!v.checkpoint)ctx.addIssue({code:"custom",path:["checkpoint"],message:"checkpoint receipt needs its resumable artifact"});
  if(v.status==="COMPLETED"&&!v.runs.length)ctx.addIssue({code:"custom",path:["runs"],message:"completed scan needs source-bound runs, including empty detections"});
  if(v.status==="NO_DATA"&&(!v.noData?.length||v.runs.length||v.scenes?.length))ctx.addIssue({code:"custom",message:"no-data outcome needs empty-source evidence and cannot contain detections or scenes"});
});
const workBase = {
  schemaVersion: z.literal(6), contract: z.literal("topomare.rockdev.discovery-work.v6"),
  jobId: UuidSchema, leaseId: UuidSchema, jobKey: Sha256Schema, workSha256: Sha256Schema,
  checkpoint: DiscoveryArtifactSchema.optional(),
};
export const DiscoverySourceWorkPayloadSchema=z.object({cellId:UuidSchema,geography:RockdevGeoJsonPolygonSchema,
  receipt:z.object({jobId:UuidSchema,receiptSha256:Sha256Schema,completedAt:IsoDateTimeSchema,
    objects:z.array(z.object({objectKey:z.string().regex(/^sha256\/[a-f0-9]{2}\/[a-f0-9]{64}$/u),sha256:Sha256Schema,
      byteSize:z.number().int().positive().max(2*1024**3),gdalProfile:z.enum(["DGT_MDT_50CM_GEOTIFF_V1","DGT_ORTOS_2025_GEOTIFF_V1","DGT_LAZ_14_V1"])}).strict()).min(1).max(200),
  }).strict(),
}).strict();
export const DiscoverySourceReceiptSchema=z.object({schemaVersion:z.literal(1),contract:z.literal("topomare.rockdev.discovery-source-receipt.v1"),
  status:z.literal("COMPLETED"),cellId:UuidSchema,receiptSha256:Sha256Schema,
  sources:z.array(z.lazy(()=>DiscoverySourceRegistrationSchema)).min(1).max(2),
  imageDigest:z.string().regex(/^sha256:[a-f0-9]{64}$/u),resources:DiscoveryResourceUsageSchema,
}).strict();
export const DiscoveryAcquisitionConfigurationSchema=z.object({
  maximumQueuedCells:z.number().int().min(1).max(1000).default(100),
  maximumDownloadBytes:z.number().int().min(1024**3).max(16*1024**3).default(8*1024**3),
}).strict();
export const DiscoveryAcquisitionStartSchema=z.object({boundaryId:UuidSchema,configuration:DiscoveryAcquisitionConfigurationSchema}).strict();
export const DiscoveryPriorityReceiptSchema=z.object({schemaVersion:z.literal(1),contract:z.literal('topomare.rockdev.priority-evaluation.v1'),
  status:z.enum(['CHECKPOINT','COMPLETED']),revision:z.number().int().positive(),evaluated:z.number().int().nonnegative(),total:z.number().int().nonnegative(),
  imageDigest:z.string().regex(/^sha256:[a-f0-9]{64}$/u),resources:DiscoveryResourceUsageSchema}).strict();
export const ScannerShadowEvaluationPayloadV1Schema=z.object({schemaVersion:z.literal(1),contract:z.literal('rockdev.scanner-shadow-evaluation.v1'),
  benchmarkId:UuidSchema,caseId:z.string().min(1).max(240),scan:DiscoveryScanPayloadSchema}).strict()
  .refine(v=>v.scan.detectors?.shadow===true,'Evaluation must explicitly isolate unqualified detectors from discovery results');
export const DiscoveryWorkSchema = z.discriminatedUnion("kind", [
  z.object({...workBase,kind:z.literal('PUBLISH_IMAGERY_OVERVIEW'),payload:ImageryOverviewPayloadSchema}).strict(),
  z.object({...workBase,kind:z.literal("REFRESH_PRIORITIES"),payload:z.object({revision:z.number().int().positive()}).strict()}).strict(),
  z.object({ ...workBase, kind: z.literal("PUBLISH_MAP_LAYERS"), payload: MapPublicationPayloadSchema }).strict(),
  z.object({ ...workBase, kind: z.literal("SCAN"), payload: DiscoveryScanPayloadSchema }).strict(),
  z.object({ ...workBase, kind: z.literal("TRAIN"), payload: RetainedDiscoveryTrainingPayloadSchema }).strict(),
  z.object({ ...workBase, kind: z.literal("EVALUATE"), payload: z.union([RetainedDiscoveryEvaluationPayloadSchema,ScannerShadowEvaluationPayloadV1Schema]) }).strict(),
  z.object({ ...workBase, kind: z.literal("REGISTER_SOURCE"), payload: DiscoverySourceWorkPayloadSchema }).strict(),
]);
export type DiscoveryWork = z.infer<typeof DiscoveryWorkSchema>;
export const DiscoveryPublishSchema = z.object({ jobId: UuidSchema, leaseId: UuidSchema, workSha256: Sha256Schema,
  receipt: z.union([ImageryOverviewReceiptSchema,DiscoveryPriorityReceiptSchema, MapPublicationReceiptSchema, DiscoveryScanReceiptSchema, DiscoveryTrainingReceiptSchema, DiscoveryEvaluationReceiptSchema,DiscoverySourceReceiptSchema]),
}).strict();
export const DiscoverySourceRegistrationSchema = z.object({
  source: DiscoveryRasterSourceSchema, modality: DiscoveryModalitySchema,
  territory: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,239}$/u), geography: RockdevGeoJsonPolygonSchema,
  priority: z.number().int().min(0).max(100).default(0),
}).strict();
export type DiscoverySourceRegistration = z.infer<typeof DiscoverySourceRegistrationSchema>;
export const DiscoveryScannerRevisionSchema=z.object({id:z.string().regex(/^[a-z0-9:_-]{1,100}$/u),label:z.string().max(160),
  engine:z.string().max(80),firstSeenAt:IsoDateTimeSchema,current:z.boolean()}).strict();
export const DiscoveryScannerHistorySchema=z.object({currentRevision:z.string().nullable(),revisions:z.array(DiscoveryScannerRevisionSchema.extend({
  candidates:z.number().int().nonnegative(),superseded:z.number().int().nonnegative()}).strict()).max(200)}).strict();
export type DiscoveryScannerHistory=z.infer<typeof DiscoveryScannerHistorySchema>;
export const DiscoveryMapMarkerSchema = z.object({
  candidateId: UuidSchema, objectId: UuidSchema, location: GeoJsonPointSchema, candidateKind: DiscoveryKindSchema,
  scannerRevision:DiscoveryScannerRevisionSchema.optional(),superseded:z.boolean().optional(),
  detectionEvidence:ScannerDetectionEvidenceV1Schema.optional(),
  measurementStatus:DiscoveryPointMeasurementStatusSchema.optional(),
  status: DiscoveryReviewStatusSchema.transform(stage => stage === 'POTENTIAL_UNVISITED' ? 'DEVELOPMENT_STARTED' as const : stage), score: z.number().min(0).max(1),
  modalities: z.array(CandidateModalitySchema).min(1).max(3), geologicalDecision: z.enum(["REJECT", "NO_VETO"]),
  sourceSummaries:z.array(OpportunitySourceSchema).max(200).optional(),
  pipeline: CandidatePipelineSchema.optional(), areaType: DiscoveryAreaTypeSchema.optional(),
  origin: CandidateOriginSchema.optional(), footprint: RockdevGeoJsonPolygonSchema.optional(),
}).strict();
export type DiscoveryMapMarker = z.infer<typeof DiscoveryMapMarkerSchema>;
export const DiscoveryCandidateSchema = DiscoveryMapMarkerSchema.extend({
  scanFreshness:z.enum(['CURRENT','STALE','NOT_REDETECTED','POLICY_EXCLUDED']).optional(),
  pointEvidence:z.record(z.number().finite()).optional(),
  pointExcerpt:DiscoveryPointExcerptSchema.optional(),
  pointExcerptOmission:z.enum(['CELL_BYTE_LIMIT','INSUFFICIENT_POINTS']).optional(),
  rockfallFeedback:DiscoveryRockfallFeedbackSchema.optional(),
  areaFeedback:DiscoveryAreaFeedbackSchema.optional(),
  reviewedPlaceId: UuidSchema.nullable(),
  footprint: RockdevGeoJsonPolygonSchema, base: RockdevGeoJsonPolygonSchema.nullable(), sourceFace: RockdevGeoJsonPolygonSchema.nullable(),
  metrics: DiscoveryMetricsSchema.nullable(), reasonCodes: z.array(z.string()).max(128), reviewFlags: z.array(z.string()).max(128),
  geology: GeologicalAssessmentSchema, geologicalGate: GeologicalGateDecisionSchema,
  excluded: z.boolean(), exclusionReasons: z.array(z.string()).max(64),
  evidence: z.array(z.object({ candidateId: UuidSchema, jobId: UuidSchema.nullable(), modality: CandidateModalitySchema,
    pipeline: CandidatePipelineSchema.optional(), engine: z.string(), sourceId: z.string(), sourceSha256: Sha256Schema, score: z.number().min(0).max(1),
    createdAt: IsoDateTimeSchema,
  }).strict()).max(100),
  /** Current import records for this object. The map marker is one winner; these keep the other pipelines. */
  sources: z.array(z.object({
    candidateId: UuidSchema, origin: CandidateOriginSchema,
  }).strict()).max(200).optional(),
  observationRevision: z.number().int().nonnegative(), createdAt: IsoDateTimeSchema,
}).strict();
export type DiscoveryCandidate = z.infer<typeof DiscoveryCandidateSchema>;
export const DiscoveryMapQuerySchema = z.object({
  west: z.coerce.number().min(-180).max(180), south: z.coerce.number().min(-90).max(90),
  east: z.coerce.number().min(-180).max(180), north: z.coerce.number().min(-90).max(90),
  minimumScore: z.coerce.number().min(0).max(1).default(0), kind: DiscoveryKindSchema.optional(),
  status: DiscoveryReviewStatusSchema.optional(), includeExcluded: z.enum(["true", "false"]).default("false").transform(v => v === "true"),
  limit: z.coerce.number().int().min(1).max(1000).default(500), cursor: UuidSchema.optional(),
  scannerRevisions:z.string().max(1616).regex(/^[a-z0-9:_,-]+$/u).transform(v=>v.split(',')).refine(v=>v.length<=16&&v.every(s=>s.length<=100)).optional(),
  currentRevision:z.string().max(100).optional(),
}).strict().refine(q => q.east > q.west && q.north > q.south && (q.east-q.west)*(q.north-q.south) <= 25, "choose a bounded viewport");
export const DiscoveryMapPageSchema = z.object({ schemaVersion: z.literal(6), contract: z.literal("topomare.rockdev.discovery-map.v6"),
  candidates: z.array(DiscoveryMapMarkerSchema).max(1000), nextCursor: UuidSchema.nullable(),
}).strict();
/** Opportunity counts for a map view (user, 2026-11-13: opportunities group like every other marker, so far zooms need
 * whole-country and whole-region totals and dense views need counts, never a sample). Filters mirror the map's own. */
const csv=<T extends z.ZodTypeAny>(item:T,max:number)=>z.string().max(4000).transform(v=>v?v.split(','):[]).pipe(z.array(item).max(max)).optional();
export const DiscoveryMapSummaryQuerySchema = z.object({
  west: z.coerce.number().min(-180).max(180), south: z.coerce.number().min(-85.0511).max(85.0511),
  east: z.coerce.number().min(-180).max(180), north: z.coerce.number().min(-85.0511).max(85.0511),
  zoom: z.coerce.number().min(0).max(22),
  /** Allowed presentation artworks, candidate kinds and source keys; absent means all. */
  artworks: csv(z.string().regex(/^[A-Z_]{1,40}$/u),32), candidateKinds: csv(z.string().regex(/^[A-Z_]{1,40}$/u),16),
  sources: csv(z.string().regex(/^[A-Za-z0-9_:-]{1,80}$/u),64),
  includeBusted:z.enum(['true','false']).default('false').transform(v=>v==='true'),
  minimumScore: z.coerce.number().min(0).max(1).default(0), includeExcluded: z.enum(["true", "false"]).default("false").transform(v => v === "true"),
}).strict().refine(q => q.east > q.west && q.north > q.south, "choose a viewport");
/** Areas are the ids of @topomare/administrative-areas (`country:PT`, `region:nuts:PT1A`). */
export const DiscoveryMapSummarySchema = z.object({
  schemaVersion: z.literal(1), contract: z.literal("topomare.rockdev.discovery-map-summary.v1"),
  /** Changes whenever the counted set changes. */
  revision: z.string().max(64),
  /** False while the server still refines some counts from the cheap identity read. */
  exact: z.boolean(),
  /** Opportunities in the view. */
  total: z.number().int().min(0),
  /** Whole-area totals for every country and region holding an opportunity in the view. */
  areas: z.array(z.object({ id: z.string().max(80), country:z.string().max(80), count: z.number().int().min(1) }).strict()).max(10000),
  /** Individual markers only when the entire filtered view fits the detail budget. */
  candidates:z.array(DiscoveryMapMarkerSchema).max(800).nullable(),
  /** Counts on a grid of a few pixels at this zoom, split by region; null when the view holds few enough to load one by one. */
  cells: z.array(z.object({ key: z.string().max(120), point: z.tuple([z.number(), z.number()]), bounds: z.tuple([z.number(), z.number(), z.number(), z.number()]),
    count: z.number().int().min(1), country: z.string().max(80).nullable(), region: z.string().max(80).nullable() }).strict()).max(60000).nullable(),
}).strict();
export type DiscoveryMapSummary = z.infer<typeof DiscoveryMapSummarySchema>;
export const DiscoveryPlaceReviewRequestSchema = z.object({
  parentId:z.string().min(1).max(512).optional(),requestId:UuidSchema, expectedObservationRevision:z.number().int().nonnegative(),
  lifecycle:RockdevPlaceLifecycleSchema, name:z.string().trim().min(1).max(240),
  reason:z.string().trim().max(10000).optional(),
}).strict();
export type DiscoveryPlaceReviewRequest = z.infer<typeof DiscoveryPlaceReviewRequestSchema>;
export const DiscoveryObservationRequestSchema = z.object({
  requestId: UuidSchema, objectId: UuidSchema.optional(), boulderId: UuidSchema.optional(),
  expectedRevision: z.number().int().nonnegative(),
  method: z.enum(["FIELD", "IMAGERY", "TERRAIN", "REVIEW"]), presence: z.enum(["PRESENT", "ABSENT", "UNCERTAIN"]),
  kind: DiscoveryKindSchema, location: GeoJsonPointSchema, footprint: RockdevGeoJsonPolygonSchema.optional(),
  suitability: z.enum(["POTENTIAL", "UNSUITABLE", "UNKNOWN"]).default("UNKNOWN"),
  baseSuitability: z.enum(["GENTLE", "OBSTRUCTED", "UNKNOWN"]).default("UNKNOWN"),
  access: z.enum(["ACCESSIBLE", "RESTRICTED", "UNKNOWN"]).default("UNKNOWN"),
  notes: z.string().trim().max(4000).default(""), observedAt: IsoDateTimeSchema,
  evidenceId: UuidSchema.optional(), sceneId: z.string().min(1).max(200).optional(),
  gps: z.object({location:GeoJsonPointSchema,accuracyMetres:z.number().min(0).max(30),observedAt:IsoDateTimeSchema}).strict().optional(),
  geologicalAssessment: GeologicalAssessmentSchema.optional(),
}).strict().superRefine((v, ctx) => {
  if (v.method === "FIELD" && (!v.evidenceId||!v.gps)) ctx.addIssue({ code: "custom", path: ["evidenceId"], message: "field observations require verified evidence and current GPS" });
  if ((v.method === "IMAGERY" || v.method === "TERRAIN") && !v.sceneId) ctx.addIssue({ code: "custom", path: ["sceneId"], message: "remote observations must identify the reviewed source scene" });
  if(v.method==="REVIEW"&&(v.presence!=="UNCERTAIN"||v.geologicalAssessment))ctx.addIssue({code:"custom",message:"a desk note cannot establish presence, absence or material observations"});
});
export type DiscoveryObservationRequest = z.infer<typeof DiscoveryObservationRequestSchema>;
// Stage decisions are provenance of their own, never fabricated field/source evidence.
// This codec is for retained records only; public observation requests stay strict.
export const DiscoveryStoredObservationSchema = z.union([
  DiscoveryObservationRequestSchema,
  DiscoveryObservationRequestSchema.innerType().extend({
    method:z.literal('CATALOG_SOURCE'),presence:z.literal('PRESENT'),kind:z.enum(['BOULDER']),
    placeId:UuidSchema,sourceId:UuidSchema,sourceSubjectId:z.string().max(240),sourceRevisionId:UuidSchema,
    citation:z.record(z.unknown()),approval:z.record(z.unknown()),
  }).strict(),
  DiscoveryObservationRequestSchema.innerType().extend({
    method: z.literal("PLACE_STAGE"), presence: z.enum(["PRESENT", "ABSENT"]),
    kind: z.enum(["BOULDER"]), placeId: UuidSchema,
    lifecycle: RockdevPlaceLifecycleSchema,sourceStageDecisionId:UuidSchema.optional(),
    horizontalUncertaintyMetres:z.number().finite().nonnegative().nullable().optional(),
  }).strict(),
]);
export const DiscoveryObjectCreateSchema=z.object({requestId:UuidSchema,kind:DiscoveryKindSchema,
  location:GeoJsonPointSchema,footprint:RockdevGeoJsonPolygonSchema.optional(),boulderId:UuidSchema.optional()}).strict();
export const DiscoverySceneRegistrationSchema = z.object({
  scene: DiscoveryLearningSceneSchema, nativeCrs: z.enum(["EPSG:3763", "EPSG:5014", "EPSG:5015", "EPSG:5016"]),
  transform: z.tuple([z.number().finite(),z.number().finite(),z.number().finite(),z.number().finite(),z.number().finite(),z.number().finite()]),
  bounds: RockdevGeoJsonPolygonSchema, preview: DiscoveryArtifactSchema.optional(),
}).strict();
export const DiscoverySceneAnnotationRequestSchema = z.object({
  requestId: UuidSchema, expectedRevision: z.number().int().nonnegative(),
  fullyReviewed: z.boolean(), reviewedRegions: DiscoveryLearningSceneSchema.innerType().shape.reviewedRegions,
  annotations: DiscoveryLearningSceneSchema.innerType().shape.annotations,
}).strict();
export const DiscoveryLearningStatusSchema = z.object({
  modality: DiscoveryModalitySchema, paused: z.boolean(), learningMode:z.enum(["POINT_COMMUNITY","RASTER_HISTORICAL"]).optional(),
  areaEvidence:z.object({retainedPlaces:z.number().int().nonnegative(),coveredPlaces:z.number().int().nonnegative(),
    trainingPlaces:z.number().int().nonnegative(),emptyPlaces:z.number().int().nonnegative()}).strict().optional(),
  positives: z.number().int().nonnegative(), negatives: z.number().int().nonnegative(), trainingAreas: z.number().int().nonnegative(),
  changedExamples: z.number().int().nonnegative(), ready: z.boolean(),
  classes:z.array(z.object({kind:z.enum(["BOULDER"]),positives:z.number().int().nonnegative(),
    negatives:z.number().int().nonnegative(),trainingAreas:z.number().int().nonnegative(),ready:z.boolean()}).strict()).length(1),
  activeModel: z.string().nullable(), lastTrainingAt: IsoDateTimeSchema.nullable(),
  pendingJobs: z.number().int().nonnegative(), message: z.string(),
}).strict();
export const DiscoveryStatusSchema = z.object({ schemaVersion: z.literal(5), contract: z.literal("topomare.rockdev.discovery-status.v5"),
  kinds: z.array(DiscoveryKindSchema), sources: z.array(z.object({ sourceId:z.string(),modality:DiscoveryModalitySchema,
    territory:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,239}$/u),resolutionMetres:z.number(),createdAt:IsoDateTimeSchema }).strict()).max(1000),
  queued: z.number().int().nonnegative(), completed: z.number().int().nonnegative(), failed: z.number().int().nonnegative(),
  candidateCount:z.number().int().nonnegative(),excludedCount:z.number().int().nonnegative(),
  learning:z.array(DiscoveryLearningStatusSchema).min(1).max(2).superRefine((items,context)=>{
    if(!items.some(item=>item.modality==='LIDAR'))context.addIssue({code:'custom',message:'LiDAR learning status is required'});
    if(new Set(items.map(item=>item.modality)).size!==items.length)context.addIssue({code:'custom',message:'Learning modalities must be unique'});
  }),
  geology:z.object({sources:z.number().int().nonnegative(),units:z.number().int().nonnegative(),policy:z.literal("UNSUITABLE_ONLY_VETO")}).strict(),
}).strict();
export type DiscoveryStatus = z.infer<typeof DiscoveryStatusSchema>;

export const DiscoveryQualityMetricsSchema=z.object({
  truePositives:z.number().int().nonnegative(),falsePositives:z.number().int().nonnegative(),falseNegatives:z.number().int().nonnegative(),
  precision:z.number().min(0).max(1),recall:z.number().min(0).max(1),f2:z.number().min(0).max(1),
}).strict();
export const DiscoveryEvaluationMetricsSchema=z.object({
  overall:DiscoveryQualityMetricsSchema,
  byKind:z.record(z.enum(["BOULDER"]),DiscoveryQualityMetricsSchema.extend({positiveObjects:z.number().int().nonnegative(),negativeObjects:z.number().int().nonnegative().optional(),negativeSpecificity:z.number().min(0).max(1).optional(),areas:z.number().int().nonnegative()}).strict()),
  byContext:z.record(z.string().min(1).max(100),z.object({positiveObjects:z.number().int().nonnegative(),truePositives:z.number().int().nonnegative(),
    falseNegatives:z.number().int().nonnegative(),recall:z.number().min(0).max(1)}).strict()),
}).strict();
export const DiscoveryLearningHistorySchema=z.object({
  pointEvaluations:z.array(z.object({sha256:Sha256Schema,kind:z.enum(["BOULDER"]),createdAt:IsoDateTimeSchema,
    accepted:z.boolean(),active:z.boolean(),invalidated:z.boolean(),reasonCodes:z.array(z.string()),
    metrics:z.record(z.object({positives:z.number().int().nonnegative(),negatives:z.number().int().nonnegative(),areas:z.number().int().nonnegative(),
      auc:z.number().min(0).max(1).nullable(),baselineAuc:z.number().min(0).max(1).nullable()}).strict())}).strict()).max(50).default([]),
  evaluations:z.array(z.object({id:UuidSchema,modelSha256:Sha256Schema,modality:DiscoveryModalitySchema,createdAt:IsoDateTimeSchema,
    gatePassed:z.boolean(),reasonCodes:z.array(z.string().max(160)).max(32),sceneCount:z.number().int().nonnegative(),
    current:DiscoveryEvaluationMetricsSchema,baseline:DiscoveryEvaluationMetricsSchema}).strict()).max(50),
  activations:z.array(z.object({id:UuidSchema,modality:DiscoveryModalitySchema,modelSha256:Sha256Schema.nullable(),
    createdAt:IsoDateTimeSchema,reason:z.string().max(1000)}).strict()).max(50),
}).strict();
export type DiscoveryLearningHistory=z.infer<typeof DiscoveryLearningHistorySchema>;
