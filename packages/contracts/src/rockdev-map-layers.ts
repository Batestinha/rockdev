import {ScanPolicyCoverageSchema} from './rockdev-scanning-plan.js';
import { z } from "zod";
import { IsoDateTimeSchema, Sha256Schema, UuidSchema } from "./common.js";
import { RockdevGeoJsonAreaSchema } from "./rockdev-map.js";
import { DiscoveryArtifactSchema, DiscoveryModalitySchema, DiscoveryRasterPreparationSchema,
  DiscoveryResourceUsageSchema } from "./rockdev-discovery-learning.js";

export const MapProductKindSchema = z.enum(["IMAGERY", "ELEVATION", "SLOPE", "HILLSHADE", "COVERAGE"]);
export const MapValueEncodingSchema = z.enum(["TERRARIUM", "SLOPE_MILLIDEGREES"]);
export const MAP_PRODUCT_DERIVATION = "DISCOVERY_MAP_NATIVE_V1" as const;
export const MapPublicationPayloadSchema = z.object({
  scanJobId: UuidSchema, modality: DiscoveryModalitySchema,
  preparation: DiscoveryRasterPreparationSchema, raster: DiscoveryArtifactSchema,
  derivation: z.literal(MAP_PRODUCT_DERIVATION),
}).strict();
export type MapPublicationPayload = z.infer<typeof MapPublicationPayloadSchema>;
export const MapProductSchema = z.object({
  kind: MapProductKindSchema, display: DiscoveryArtifactSchema,
  values: DiscoveryArtifactSchema.optional(), encoding: MapValueEncodingSchema.optional(),
  minimumZoom: z.number().int().min(0).max(19), maximumZoom: z.number().int().min(0).max(19),
  resolutionMetres: z.number().positive(),
}).strict().superRefine((v, c) => {
  if (v.minimumZoom > v.maximumZoom || Boolean(v.values) !== Boolean(v.encoding))
    c.addIssue({code: "custom", message: "Map products need ordered zooms and bound numeric encoding"});
  const expected=v.kind==='ELEVATION'?'TERRARIUM':v.kind==='SLOPE'?'SLOPE_MILLIDEGREES':undefined;
  if(v.encoding!==expected)c.addIssue({code:"custom",message:"Only elevation and slope products carry their respective numeric encoding"});
});
export const MapPublicationReceiptSchema = z.object({
  schemaVersion: z.literal(1), contract: z.literal("topomare.rockdev.map-publication.v1"),
  status: z.enum(["CHECKPOINT", "COMPLETED"]), checkpoint: DiscoveryArtifactSchema.optional(),
  scanJobId: UuidSchema, sourceSha256: Sha256Schema, rasterSha256: Sha256Schema,
  derivation: z.literal(MAP_PRODUCT_DERIVATION), modality: DiscoveryModalitySchema,
  coreBounds: z.tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()]),
  footprint: RockdevGeoJsonAreaSchema,
  validCorePixels: z.number().int().nonnegative(),policyCoverage:ScanPolicyCoverageSchema.optional(), totalCorePixels: z.number().int().positive(),
  products: z.array(MapProductSchema).max(5),
  terrainStatistics:z.object({meanSlopeDegrees:z.number().min(0).max(90),roughnessMetres:z.number().finite().nonnegative(),validPixels:z.number().int().positive()}).strict().optional(),
  imageDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/u), resources: DiscoveryResourceUsageSchema,
}).strict().superRefine((v, c) => {
  if (v.terrainStatistics&&(v.modality!=='LIDAR'||v.terrainStatistics.validPixels>v.validCorePixels))c.addIssue({code:'custom',message:'Terrain statistics must bind valid LiDAR core pixels'});
  if (v.validCorePixels > v.totalCorePixels || (v.status === "CHECKPOINT" && !v.checkpoint) ||
    (v.validCorePixels===0&&v.products.length>0) ||
    new Set(v.products.map(p => p.kind)).size !== v.products.length ||
    (v.status === "COMPLETED" && v.validCorePixels > 0 &&
      (v.modality === "LIDAR" ? ["ELEVATION", "SLOPE", "HILLSHADE", "COVERAGE"] : ["IMAGERY", "COVERAGE"])
        .some(kind => !v.products.some(p => p.kind === kind))))
    c.addIssue({code: "custom", message: "Publication must account for its valid core and complete product set"});
});
export type MapPublicationReceipt = z.infer<typeof MapPublicationReceiptSchema>;
export type MapProduct = z.infer<typeof MapProductSchema>;
export const MapLayerSourceSchema = z.object({
  sourceId: z.string().min(1).max(200), sourceSha256: Sha256Schema,
  sourceVersion: z.string().min(1).max(200), acquiredAt: IsoDateTimeSchema.nullable(),
  nativeResolutionMetres: z.number().positive(), verticalDatum: z.string().max(200).nullable(),
  attribution: z.string().max(1000), license: z.string().max(500),
}).strict();
export const MapLayerDescriptorSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,79}$/u), title: z.string().max(120),
  kind: z.enum(["IMAGERY", "ELEVATION", "SLOPE", "HILLSHADE", "COVERAGE", "GEOLOGY"]), modality: DiscoveryModalitySchema.nullable(),
  revision: z.string().regex(/^[0-9]{1,18}$/u),
  availability: z.enum(["READY", "PUBLISHING", "UNAVAILABLE", "FAILED"]),
  minimumZoom: z.number().int().min(0).max(19), maximumZoom: z.number().int().min(0).max(19),
  tiles: z.string().max(500), vectorSourceLayer:z.literal('units').optional(), valueTiles: z.string().max(500).optional(),
  encoding: MapValueEncodingSchema.optional(), units: z.enum(["m", "°"]).optional(),
  legend: z.array(z.object({value: z.number().finite(), color: z.string().regex(/^#[a-f0-9]{6}$/iu)}).strict()).max(10),
  sources: z.array(MapLayerSourceSchema).max(32), sourcesTruncated: z.boolean(),
  cells:z.array(z.object({sourceSha256:Sha256Schema,footprint:RockdevGeoJsonAreaSchema}).strict()).max(500),
  footprint: RockdevGeoJsonAreaSchema.nullable(), offlineAllowed: z.boolean(),
  delivery: z.enum(["IMMUTABLE", "LIVE"]),
  provider: z.object({title:z.string().max(200),attribution:z.string().max(1000),
    url:z.string().url().max(500),scale:z.number().int().positive().optional(),
    note:z.string().max(1000)}).strict().optional(),
}).strict();
export type MapLayerDescriptor = z.infer<typeof MapLayerDescriptorSchema>;
export const MapLayerCatalogSchema = z.object({
  schemaVersion: z.literal(1), contract: z.literal("topomare.rockdev.map-layers.v1"),
  revision: z.string().regex(/^[0-9]{1,18}$/u), generatedAt: IsoDateTimeSchema,
  layers: z.array(MapLayerDescriptorSchema).max(8),
}).strict();
export type MapLayerCatalog = z.infer<typeof MapLayerCatalogSchema>;
export const MapLayerQuerySchema = z.object({
  west: z.coerce.number().min(-180).max(180), south: z.coerce.number().min(-85).max(85),
  east: z.coerce.number().min(-180).max(180), north: z.coerce.number().min(-85).max(85),
  sourceSha256: Sha256Schema.optional(), revision: z.string().regex(/^[0-9]{1,18}$/u).optional(),
}).strict().refine(v => v.east > v.west && v.north > v.south && v.east-v.west <= 30 && v.north-v.south <= 30,
  "Choose a bounded map view");
export const MapLayerStateSchema = z.object({
  id: z.string().min(1).max(200), visible: z.boolean(), opacity: z.number().min(0).max(1),
}).strict();
export type MapLayerState = z.infer<typeof MapLayerStateSchema>;

export const GeologicalSheetSchema=z.object({code:z.string().max(40),title:z.string().max(200),
  year:z.number().int().nullable(),edition:z.string().max(200).nullable(),
  published:z.boolean(),hasExplanatoryNotes:z.boolean(),url:z.string().url().max(500)}).strict();
export const MapLayerInspectionSchema=z.object({layerId:z.string().max(80),revision:z.string().regex(/^[0-9]{1,18}$/u),
  samples:z.array(z.object({coordinate:z.tuple([z.number(),z.number()]),
    status:z.enum(["COMPLETE","UNAVAILABLE"]),value:z.number().finite().nullable(),
    source:MapLayerSourceSchema.optional(),samplingResolutionMetres:z.number().positive().optional(),
    units:z.enum(["m","°"]).nullable().optional(),sheets:z.array(GeologicalSheetSchema).max(8).optional(),
    retrievedAt:IsoDateTimeSchema.optional(),note:z.string().max(1000).optional()}).strict()).min(1).max(64)}).strict();
export type MapLayerInspection=z.infer<typeof MapLayerInspectionSchema>;

export const ELEVATION_LEGEND = [{value:-100,color:"#253494"},{value:0,color:"#2c7fb8"},
  {value:500,color:"#41b6c4"},{value:1500,color:"#ffffcc"},{value:3000,color:"#a6611a"}];
export const SLOPE_LEGEND = [{value:0,color:"#edf8e9"},{value:15,color:"#74c476"},
  {value:30,color:"#ffff33"},{value:45,color:"#fd8d3c"},{value:60,color:"#bd0026"},{value:90,color:"#54278f"}];
