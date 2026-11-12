import { z } from "zod";
import { GeoJsonPointSchema, IsoDateTimeSchema, Sha256Schema } from "./common.js";
import { RockdevGeoJsonPolygonSchema } from "./rockdev-map.js";
import {ImportedPipelineKeySchema} from "./discovery-sources.js";
import { CandidatePipelineSchema } from "./rockdev-discovery.js";
import { DiscoveryAreaTypeSchema } from "./discovery-area-types.js";

export const ImportedCandidatePipelineSchema = ImportedPipelineKeySchema;
export type ImportedCandidatePipeline = z.infer<typeof ImportedCandidatePipelineSchema>;

const Details = z.record(z.union([z.string().max(300), z.number().finite(), z.boolean()]))
  .refine(v => Object.keys(v).length <= 24, "too many detail fields");

/** A cliff line from an external dataset (OpenStreetMap natural=cliff, face on its right-hand side). */
const CliffLineSchema = z.object({ type: z.literal("LineString"),
  coordinates: z.array(z.tuple([z.number().finite().min(-180).max(180), z.number().finite().min(-90).max(90)])).min(2).max(2_000) }).strict();

/**
 * One record of an external dataset. Direct records are presented as boulders;
 * area records name their search-area type and must supply a measured polygon;
 * cliff records are a stretch of a mapped cliff line, presented as a cliff
 * opportunity (POTENTIAL_CLIFF) whose outline is the line buffered by the importer.
 */
export const CandidateImportRecordSchema = z.discriminatedUnion("scope", [
  z.object({
    scope: z.literal("DIRECT"), recordKey: z.string().min(1).max(160), location: GeoJsonPointSchema,
    footprint: RockdevGeoJsonPolygonSchema.nullable(), uncertaintyMetres: z.number().min(1).max(250),
    label: z.string().min(1).max(200), recordUrl: z.string().url().max(500).nullable(),
    scoreAdjustment: z.number().min(-0.5).max(0.5).default(0), details: Details,
  }).strict(),
  z.object({
    scope: z.literal("AREA"), recordKey: z.string().min(1).max(160), areaType: DiscoveryAreaTypeSchema,
    location: GeoJsonPointSchema, footprint: RockdevGeoJsonPolygonSchema,
    label: z.string().min(1).max(200), recordUrl: z.string().url().max(500).nullable(),
    scoreAdjustment: z.number().min(-0.5).max(0.5).default(0), details: Details,
  }).strict(),
  z.object({
    scope: z.literal("CLIFF"), recordKey: z.string().min(1).max(160), location: GeoJsonPointSchema, line: CliffLineSchema,
    label: z.string().min(1).max(200), recordUrl: z.string().url().max(500).nullable(),
    scoreAdjustment: z.number().min(-0.5).max(0.5).default(0), details: Details,
  }).strict(),
]);
export type CandidateImportRecord = z.infer<typeof CandidateImportRecordSchema>;

export const CandidateImportSnapshotSchema = z.object({
  contract: z.literal("topomare.rockdev.candidate-import.v1"), pipeline: ImportedCandidatePipelineSchema,
  sourceSha256: Sha256Schema, sourceUrl: z.string().url().max(500).nullable(), fetchedAt: IsoDateTimeSchema,
  records: z.array(CandidateImportRecordSchema).max(200_000),
}).strict().refine(s => new Set(s.records.map(r => r.recordKey)).size === s.records.length, "record keys must be unique");
export type CandidateImportSnapshot = z.infer<typeof CandidateImportSnapshotSchema>;

/** A snapshot's identity and size, for imports that stream their records instead of holding them in memory. */
export const CandidateImportSourceSchema = z.object({
  contract: z.literal("topomare.rockdev.candidate-import.v1"), pipeline: ImportedCandidatePipelineSchema,
  sourceSha256: Sha256Schema, sourceUrl: z.string().url().max(500).nullable(), fetchedAt: IsoDateTimeSchema,
  recordCount: z.number().int().nonnegative().max(200_000),
}).strict();
export type CandidateImportSource = z.infer<typeof CandidateImportSourceSchema>;

export const CandidatePipelineSettingsSchema = z.object({
  pipelines: z.array(z.object({
    key: CandidatePipelineSchema, label: z.string(), labelPolicy: z.enum(["SCANNER", "PRESENCE_VIA_SCANNER", "NONE"]),
    defaultScore: z.number().min(0).max(1), attribution: z.string().nullable(), enabled: z.boolean(), revision: z.number().int().positive(),
    activeSnapshot: z.object({ id: z.string().uuid(), sourceSha256: Sha256Schema, featureCount: z.number().int().nonnegative(), activatedAt: IsoDateTimeSchema }).strict().nullable(),
  }).strict()),
}).strict();
export type CandidatePipelineSettings = z.infer<typeof CandidatePipelineSettingsSchema>;
export const CandidatePipelineUpdateSchema = z.object({
  key: ImportedCandidatePipelineSchema, expectedRevision: z.number().int().positive(), enabled: z.boolean(),
}).strict();
