import { z } from "zod";
import { GeoJsonPointSchema, IsoDateTimeSchema, Sha256Schema, UuidSchema } from "./common.js";
import { RockdevGeoJsonPolygonSchema } from "./rockdev-map.js";
import { RockdevCliffToeApronConfigurationSchema, RockdevCliffToeCandidateEvidenceSchema } from "./rockdev-detector-generation.js";

export const NationalTerritorySchema = z.enum(["MAINLAND", "MADEIRA", "AZORES"]);
export const NationalMetricCrsSchema = z.enum(["EPSG:3763", "EPSG:5014", "EPSG:5015", "EPSG:5016"]);
const Bounds = z.tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()])
  .refine(b => b[0] < b[2] && b[1] < b[3], "bounds must have positive area");
const Identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/u);
export const NationalSourceAssetSchema = z.object({
  fileName: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}\.tif$/u),
  sha256: Sha256Schema, byteSize: z.number().int().positive().max(2 * 1024 ** 3),
  metricBounds: Bounds,
  downloadUrl: z.string().url().max(2000).nullable(),
  acquisitionObjectKey: z.string().regex(/^sha256\/[a-f0-9]{2}\/[a-f0-9]{64}$/u).optional(),
}).strict();
export const NationalDetectorSourceSchema = z.object({
  schemaVersion: z.literal(1), contract: z.literal("topomare.rockdev.national-detector-source.v1"),
  sourceId: Identifier, sourceVersion: Identifier, territory: NationalTerritorySchema,
  title: z.string().min(1).max(240), acquiredAt: IsoDateTimeSchema.nullable(),
  product: z.literal("DTM"), nativeCrs: NationalMetricCrsSchema,
  verticalDatum: z.string().min(1).max(240), resolutionMetres: z.number().min(0.1).max(2),
  coverage: RockdevGeoJsonPolygonSchema, license: z.string().min(1).max(1000),
  attribution: z.string().min(1).max(1000), metadataUrl: z.string().url().max(2000),
  analysisAllowed: z.literal(true), sampleVerifiedAt: IsoDateTimeSchema,
  assets: z.array(NationalSourceAssetSchema).min(1).max(10_000),
  access: z.object({fileName: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}\.geojson$/u),
    sha256: Sha256Schema, byteSize: z.number().int().positive().max(64 * 1024 ** 2),
    snapshotAt: IsoDateTimeSchema, crs: z.literal("EPSG:4326")}).strict(),
}).strict().superRefine((s, ctx) => {
  if (new Set(s.assets.map(a => a.fileName)).size !== s.assets.length) ctx.addIssue({code:"custom", message:"source filenames must be unique"});
  const crs = s.nativeCrs;
  if ((s.territory === "MAINLAND" && crs !== "EPSG:3763") || (s.territory === "MADEIRA" && crs !== "EPSG:5016") ||
      (s.territory === "AZORES" && crs !== "EPSG:5014" && crs !== "EPSG:5015")) ctx.addIssue({code:"custom", message:"source CRS does not match its territory"});
});
export type NationalDetectorSource = z.infer<typeof NationalDetectorSourceSchema>;
export const NationalDetectorProfileSchema = z.object({
  profileId: UuidSchema, sourceManifestSha256: Sha256Schema,
  geography: RockdevGeoJsonPolygonSchema,
  algorithm: z.literal("CLIFF_TOE_APRON_GRID_V2"), algorithmSha256: Sha256Schema,
  configuration: RockdevCliffToeApronConfigurationSchema,
  configurationSha256: Sha256Schema,
}).strict().refine(p => p.configuration.analysisResolutionMetres === 2,
  "the national grid uses the reviewed, world-aligned 2 metre analysis resolution");
export type NationalDetectorProfile = z.infer<typeof NationalDetectorProfileSchema>;
export const NationalStageSchema = z.enum(["ACQUIRE", "PREPARE", "SCAN", "PUBLISH", "COMPLETED"]);
export const NationalDetectorWorkSchema = z.object({
  schemaVersion: z.literal(1), contract: z.literal("topomare.rockdev.national-detector-work.v1"),
  jobId: UuidSchema, jobKey: Sha256Schema, leaseId: UuidSchema, stage: NationalStageSchema,
  cell: z.object({crs: NationalMetricCrsSchema, x: z.number().int(), y: z.number().int(), sizeMetres:z.literal(2000),
    bounds: Bounds, haloMetres:z.number().int().min(256).max(2048)}).strict(),
  source: NationalDetectorSourceSchema, profile: NationalDetectorProfileSchema,
}).strict();
export type NationalDetectorWork = z.infer<typeof NationalDetectorWorkSchema>;
export const NationalCandidateSchema = RockdevCliffToeCandidateEvidenceSchema.omit({candidateId:true, profileId:true, profileDigest:true, nms:true})
  .extend({stableGridKey:z.string().regex(/^EPSG:[0-9]+:-?[0-9]+:-?[0-9]+:-?[0-9]+:-?[0-9]+$/u),
    metricLocation:z.tuple([z.number().finite(),z.number().finite()])}).strict();
export type NationalCandidate = z.infer<typeof NationalCandidateSchema>;
export const NationalDetectorRunSchema = z.object({
  schemaVersion:z.literal(1), contract:z.literal("topomare.rockdev.national-detector-run.v1"),
  jobId:UuidSchema, jobKey:Sha256Schema, algorithmSha256:Sha256Schema,
  sourceManifestSha256:Sha256Schema, profileDigest:Sha256Schema,
  candidates:z.array(NationalCandidateSchema).max(10_000),
  generatedAt:IsoDateTimeSchema,
}).strict();
export type NationalDetectorRun = z.infer<typeof NationalDetectorRunSchema>;
export const NationalDetectorStageReceiptSchema = z.object({
  jobId:UuidSchema, leaseId:UuidSchema, stage:NationalStageSchema,
  receiptSha256:Sha256Schema,
  artifacts:z.array(z.object({fileName:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/u),sha256:Sha256Schema,byteSize:z.number().int().positive().max(2*1024**3)}).strict()).max(128),
}).strict();
export const NationalDetectorObservationSchema = z.object({
  location:GeoJsonPointSchema, accuracyMetres:z.number().positive().max(30), observedAt:IsoDateTimeSchema,
}).strict();
