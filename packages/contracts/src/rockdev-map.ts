import { z } from "zod";
import {
  GeoJsonPointSchema,
  IsoDateTimeSchema,
  NonEmptyIdentifierSchema,
  Sha256Schema,
  UuidSchema,
} from "./common.js";

export const ROCKDEV_MAP_CATALOG_CONTRACT = "topomare.rockdev.map-catalog.v1" as const;
export const ROCKDEV_MAP_CATALOG_V2_CONTRACT = "topomare.rockdev.map-catalog.v2" as const;
export const ROCKDEV_DETECTOR_RUN_CONTRACT = "topomare.rockdev.detector-run.v1" as const;

const LongitudeSchema = z.number().min(-180).max(180);
const LatitudeSchema = z.number().min(-90).max(90);
const PositionSchema = z.tuple([LongitudeSchema, LatitudeSchema]);

function positionsEqual(left: [number, number], right: [number, number]): boolean {
  return left[0] === right[0] && left[1] === right[1];
}

const LinearRingSchema = z.array(PositionSchema).min(4).max(20_000)
  .refine((ring) => positionsEqual(ring[0]!, ring.at(-1)!), {
    message: "GeoJSON linear rings must be closed",
  });
const PolygonCoordinatesSchema = z.array(LinearRingSchema).min(1).max(1_000);

export const RockdevGeoJsonPolygonSchema = z.object({
  type: z.literal("Polygon"),
  coordinates: PolygonCoordinatesSchema,
}).strict();

export const RockdevGeoJsonMultiPolygonSchema = z.object({
  type: z.literal("MultiPolygon"),
  coordinates: z.array(PolygonCoordinatesSchema).min(1).max(1_000),
}).strict();

export const RockdevGeoJsonAreaSchema = z.union([
  RockdevGeoJsonPolygonSchema,
  RockdevGeoJsonMultiPolygonSchema,
]);
export type RockdevGeoJsonArea = z.infer<typeof RockdevGeoJsonAreaSchema>;

const CredentialFreeHttpsUrlSchema = z.string().url().superRefine((value, context) => {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.hash !== ""
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "map URLs must be credential-free HTTPS without a fragment",
    });
  }
});

const CredentialFreeHttpsBaseUrlSchema = CredentialFreeHttpsUrlSchema.superRefine(
  (value, context) => {
    if (new URL(value).search !== "") {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "map service base URLs cannot contain a query",
      });
    }
  },
);

const PmtilesUrlSchema = CredentialFreeHttpsUrlSchema.superRefine((value, context) => {
  if (!new URL(value).pathname.endsWith(".pmtiles")) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "PMTiles URLs must end in .pmtiles" });
  }
});

const XyzUrlTemplateSchema = z.string().max(2_048).superRefine((value, context) => {
  for (const placeholder of ["{z}", "{x}", "{y}"]) {
    if (value.split(placeholder).length !== 2) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: `XYZ templates must contain ${placeholder} exactly once`,
      });
    }
  }
  const candidate = value.replace("{z}", "0").replace("{x}", "0").replace("{y}", "0");
  const parsed = CredentialFreeHttpsUrlSchema.safeParse(candidate);
  if (!parsed.success) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "XYZ templates must resolve to credential-free HTTPS URLs",
    });
  }
});

export const RockdevMapSourceRoleSchema = z.enum([
  "VECTOR_BASEMAP",
  "SATELLITE_BASEMAP",
  "LIDAR_DEM",
  "LIDAR_SLOPE",
  "LIDAR_CONTOURS",
]);
export type RockdevMapSourceRole = z.infer<typeof RockdevMapSourceRoleSchema>;

export const RockdevMapSourceRightsSchema = z.object({
  viewAllowed: z.literal(true),
  offlineAllowed: z.boolean(),
  analysisAllowed: z.boolean(),
  redistributionAllowed: z.boolean(),
  licenseUrl: CredentialFreeHttpsUrlSchema,
  reviewedAt: IsoDateTimeSchema,
  basisSha256: Sha256Schema,
}).strict().superRefine((rights, context) => {
  if (rights.offlineAllowed && !rights.redistributionAllowed) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["offlineAllowed"],
      message: "offline map packs require redistribution rights",
    });
  }
});
export type RockdevMapSourceRights = z.infer<typeof RockdevMapSourceRightsSchema>;

const AttributionSchema = z.object({
  text: z.string().trim().min(1).max(240),
  url: CredentialFreeHttpsUrlSchema,
}).strict();

const MapSourceCommon = {
  sourceId: NonEmptyIdentifierSchema,
  sourceVersion: NonEmptyIdentifierSchema,
  title: z.string().trim().min(1).max(120),
  role: RockdevMapSourceRoleSchema,
  regionId: NonEmptyIdentifierSchema.optional(),
  coverage: RockdevGeoJsonAreaSchema,
  minimumZoom: z.number().int().min(0).max(19),
  maximumZoom: z.number().int().min(0).max(19),
  defaultPriority: z.number().int().min(0).max(1_000),
  attribution: AttributionSchema,
  rights: RockdevMapSourceRightsSchema,
};

const HostedArchiveCommon = {
  archiveUrl: PmtilesUrlSchema,
  archiveSha256: Sha256Schema,
  archiveByteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
};

const VectorPmtilesSourceSchema = z.object({
  ...MapSourceCommon,
  ...HostedArchiveCommon,
  kind: z.literal("VECTOR_PMTILES"),
  role: z.enum(["VECTOR_BASEMAP", "LIDAR_CONTOURS"]),
  vectorSchema: z.enum(["OPENMAPTILES", "PROTOMAPS"]).optional(),
  sourceLayer: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u).optional(),
}).strict();

const RasterPmtilesSourceSchema = z.object({
  ...MapSourceCommon,
  ...HostedArchiveCommon,
  kind: z.literal("RASTER_PMTILES"),
  role: z.enum(["SATELLITE_BASEMAP", "LIDAR_SLOPE"]),
  tileSize: z.union([z.literal(256), z.literal(512)]),
}).strict();

const RasterDemPmtilesSourceSchema = z.object({
  ...MapSourceCommon,
  ...HostedArchiveCommon,
  kind: z.literal("RASTER_DEM_PMTILES"),
  role: z.literal("LIDAR_DEM"),
  encoding: z.literal("terrarium"),
  tileSize: z.union([z.literal(256), z.literal(512)]),
  verticalDatum: z.literal("CASCAIS_HEIGHT"),
  resolutionClass: z.enum(["BASE", "DETAIL"]).optional(),
  nativeResolutionMetres: z.number().positive().max(100).optional(),
}).strict();

const XyzRasterSourceSchema = z.object({
  ...MapSourceCommon,
  kind: z.literal("XYZ_RASTER"),
  role: z.literal("SATELLITE_BASEMAP"),
  urlTemplate: XyzUrlTemplateSchema,
  tileSize: z.union([z.literal(256), z.literal(512)]),
  rights: RockdevMapSourceRightsSchema.refine(
    (rights) => !rights.offlineAllowed && !rights.redistributionAllowed,
    "browser-direct XYZ sources must be online-only",
  ),
}).strict();

const WmsRasterSourceSchema = z.object({
  ...MapSourceCommon,
  kind: z.literal("WMS_RASTER"),
  role: z.literal("SATELLITE_BASEMAP"),
  baseUrl: CredentialFreeHttpsBaseUrlSchema,
  version: z.literal("1.1.1"),
  spatialReference: z.literal("EPSG:3857"),
  layers: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._,:-]{0,511}$/u),
  styles: z.string().regex(/^[A-Za-z0-9._,:-]{0,511}$/u).default(""),
  format: z.enum(["image/png", "image/jpeg"]),
  tileSize: z.union([z.literal(256), z.literal(512)]),
  rights: RockdevMapSourceRightsSchema.refine(
    (rights) => !rights.offlineAllowed && !rights.redistributionAllowed,
    "browser-direct WMS sources must be online-only",
  ),
}).strict();

export const RockdevMapSourceV1Schema = z.discriminatedUnion("kind", [
  VectorPmtilesSourceSchema,
  RasterPmtilesSourceSchema,
  RasterDemPmtilesSourceSchema,
  XyzRasterSourceSchema,
  WmsRasterSourceSchema,
]).superRefine((source, context) => {
  if (source.kind === "RASTER_DEM_PMTILES" &&
      (source.resolutionClass === undefined) !== (source.nativeResolutionMetres === undefined)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: [source.resolutionClass === undefined ? "resolutionClass" : "nativeResolutionMetres"],
      message: "legacy terrain resolution fields must be supplied together",
    });
  }
  if (source.minimumZoom > source.maximumZoom) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["maximumZoom"],
      message: "maximum zoom must not be lower than minimum zoom",
    });
  }
  if ("archiveUrl" in source && !source.rights.redistributionAllowed) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["rights", "redistributionAllowed"],
      message: "RockDev-hosted archives require redistribution rights",
    });
  }
});
export type RockdevMapSourceV1 = z.infer<typeof RockdevMapSourceV1Schema>;

export const RockdevMapCatalogV1Schema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal(ROCKDEV_MAP_CATALOG_CONTRACT),
  catalogVersion: NonEmptyIdentifierSchema,
  generatedAt: IsoDateTimeSchema,
  sources: z.array(RockdevMapSourceV1Schema).min(1).max(100),
}).strict().superRefine((catalog, context) => {
  const identities = new Set<string>();
  for (const [index, source] of catalog.sources.entries()) {
    if (identities.has(source.sourceId)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["sources", index, "sourceId"],
        message: "map source IDs must be unique",
      });
    }
    identities.add(source.sourceId);
  }
  if (!catalog.sources.some((source) => source.role === "VECTOR_BASEMAP")) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["sources"],
      message: "the map catalog requires a selectable vector basemap",
    });
  }
});
export type RockdevMapCatalogV1 = z.infer<typeof RockdevMapCatalogV1Schema>;

export const RockdevMapSourceRoleV2Schema = z.enum([
  "VECTOR_BASEMAP",
  "IMAGERY_BASEMAP",
  "LIDAR_DEM",
  "LIDAR_SLOPE",
  "LIDAR_CONTOURS",
  "TRAIL_OVERLAY",
]);
export type RockdevMapSourceRoleV2 = z.infer<typeof RockdevMapSourceRoleV2Schema>;

const MapSourceCommonV2 = {
  ...MapSourceCommon,
  role: RockdevMapSourceRoleV2Schema,
};

const VectorPmtilesSourceV2Schema = z.object({
  ...MapSourceCommonV2,
  ...HostedArchiveCommon,
  kind: z.literal("VECTOR_PMTILES"),
  role: z.enum(["VECTOR_BASEMAP", "LIDAR_CONTOURS"]),
  vectorSchema: z.enum(["OPENMAPTILES", "PROTOMAPS"]).optional(),
  sourceLayer: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u).optional(),
}).strict();

const VectorTrailsPmtilesSourceV2Schema = z.object({
  ...MapSourceCommonV2,
  ...HostedArchiveCommon,
  kind: z.literal("VECTOR_TRAILS_PMTILES"),
  role: z.literal("TRAIL_OVERLAY"),
  sourceLayer: z.literal("trails"),
  junctionSourceLayer: z.literal("trail_junctions"),
  sourceSnapshot: IsoDateTimeSchema,
}).strict();

const RasterPmtilesSourceV2Schema = z.object({
  ...MapSourceCommonV2,
  ...HostedArchiveCommon,
  kind: z.literal("RASTER_PMTILES"),
  role: z.enum(["IMAGERY_BASEMAP", "LIDAR_SLOPE"]),
  tileSize: z.union([z.literal(256), z.literal(512)]),
  format: z.enum(["WEBP", "PNG", "JPEG"]).optional(),
}).strict();

const CompositeImageryOnlineV2Schema = z.object({
  kind: z.literal("WMS_RASTER"),
  coverage: RockdevGeoJsonAreaSchema,
  minimumZoom: z.number().int().min(0).max(19),
  maximumZoom: z.number().int().min(0).max(19),
  baseUrl: CredentialFreeHttpsBaseUrlSchema,
  version: z.literal("1.1.1"),
  spatialReference: z.literal("EPSG:3857"),
  layers: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._,:-]{0,511}$/u),
  styles: z.string().regex(/^[A-Za-z0-9._,:-]{0,511}$/u).default(""),
  format: z.enum(["image/png", "image/jpeg"]),
  tileSize: z.union([z.literal(256), z.literal(512)]),
}).strict().refine((online) => online.minimumZoom <= online.maximumZoom, {
  path: ["maximumZoom"],
  message: "online imagery maximum zoom must not be lower than minimum zoom",
});

const CompositeImagerySourceV2Schema = z.object({
  ...MapSourceCommonV2,
  ...HostedArchiveCommon,
  kind: z.literal("COMPOSITE_IMAGERY"),
  role: z.literal("IMAGERY_BASEMAP"),
  tileSize: z.literal(256),
  format: z.literal("WEBP"),
  online: CompositeImageryOnlineV2Schema,
}).strict();

const RasterDemPmtilesSourceV2Schema = z.object({
  ...MapSourceCommonV2,
  ...HostedArchiveCommon,
  kind: z.literal("RASTER_DEM_PMTILES"),
  role: z.literal("LIDAR_DEM"),
  encoding: z.literal("terrarium"),
  tileSize: z.union([z.literal(256), z.literal(512)]),
  verticalDatum: z.literal("CASCAIS_HEIGHT"),
  resolutionClass: z.enum(["BASE", "DETAIL"]),
  nativeResolutionMetres: z.number().positive().max(100),
}).strict();

const XyzRasterSourceV2Schema = z.object({
  ...MapSourceCommonV2,
  kind: z.literal("XYZ_RASTER"),
  role: z.literal("IMAGERY_BASEMAP"),
  urlTemplate: XyzUrlTemplateSchema,
  tileSize: z.union([z.literal(256), z.literal(512)]),
  rights: RockdevMapSourceRightsSchema.refine(
    (rights) => !rights.offlineAllowed && !rights.redistributionAllowed,
    "browser-direct XYZ sources must be online-only",
  ),
}).strict();

const WmsRasterSourceV2Schema = z.object({
  ...MapSourceCommonV2,
  kind: z.literal("WMS_RASTER"),
  role: z.literal("IMAGERY_BASEMAP"),
  baseUrl: CredentialFreeHttpsBaseUrlSchema,
  version: z.literal("1.1.1"),
  spatialReference: z.literal("EPSG:3857"),
  layers: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._,:-]{0,511}$/u),
  styles: z.string().regex(/^[A-Za-z0-9._,:-]{0,511}$/u).default(""),
  format: z.enum(["image/png", "image/jpeg"]),
  tileSize: z.union([z.literal(256), z.literal(512)]),
  rights: RockdevMapSourceRightsSchema.refine(
    (rights) => !rights.offlineAllowed && !rights.redistributionAllowed,
    "browser-direct WMS sources must be online-only",
  ),
}).strict();

export const RockdevMapSourceV2Schema = z.discriminatedUnion("kind", [
  VectorPmtilesSourceV2Schema,
  VectorTrailsPmtilesSourceV2Schema,
  RasterPmtilesSourceV2Schema,
  CompositeImagerySourceV2Schema,
  RasterDemPmtilesSourceV2Schema,
  XyzRasterSourceV2Schema,
  WmsRasterSourceV2Schema,
]).superRefine((source, context) => {
  if (source.minimumZoom > source.maximumZoom) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["maximumZoom"],
      message: "maximum zoom must not be lower than minimum zoom",
    });
  }
  if ("archiveUrl" in source && !source.rights.redistributionAllowed) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["rights", "redistributionAllowed"],
      message: "RockDev-hosted archives require redistribution rights",
    });
  }
  if (source.kind === "COMPOSITE_IMAGERY" &&
      (!source.rights.offlineAllowed || !source.rights.redistributionAllowed)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["rights"],
      message: "composite imagery requires a redistributable offline master",
    });
  }
});
export type RockdevMapSourceV2 = z.infer<typeof RockdevMapSourceV2Schema>;

export const RockdevTrailRoutingGraphV1Schema = z.object({
  contract: z.literal("topomare.rockdev.trail-routing-graph.v1"),
  graphVersion: NonEmptyIdentifierSchema,
  archiveUrl: CredentialFreeHttpsUrlSchema.superRefine((value, context) => {
    if (!new URL(value).pathname.endsWith(".pbf")) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "routing graph URLs must end in .pbf" });
    }
  }),
  archiveSha256: Sha256Schema,
  archiveByteSize: z.number().int().positive().max(67_108_864),
  sourceSnapshot: IsoDateTimeSchema,
  coverage: RockdevGeoJsonAreaSchema,
  nodeCount: z.number().int().nonnegative().max(10_000_000),
  edgeCount: z.number().int().nonnegative().max(20_000_000),
}).strict();
export type RockdevTrailRoutingGraphV1 = z.infer<typeof RockdevTrailRoutingGraphV1Schema>;

export const RockdevMapCatalogV2Schema = z.object({
  schemaVersion: z.literal(2),
  contract: z.literal(ROCKDEV_MAP_CATALOG_V2_CONTRACT),
  catalogVersion: NonEmptyIdentifierSchema,
  generatedAt: IsoDateTimeSchema,
  areas: z.object({
    park: RockdevGeoJsonAreaSchema,
    land: RockdevGeoJsonAreaSchema,
    acquisition: RockdevGeoJsonAreaSchema,
    terrainSupport: RockdevGeoJsonAreaSchema,
  }).strict(),
  sources: z.array(RockdevMapSourceV2Schema).min(1).max(100),
  trailRoutingGraph: RockdevTrailRoutingGraphV1Schema.optional(),
}).strict().superRefine((catalog, context) => {
  const identities = new Set<string>();
  for (const [index, source] of catalog.sources.entries()) {
    if (identities.has(source.sourceId)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["sources", index, "sourceId"],
        message: "map source IDs must be unique",
      });
    }
    identities.add(source.sourceId);
  }
  if (!catalog.sources.some((source) => source.role === "VECTOR_BASEMAP")) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["sources"],
      message: "the map catalog requires a selectable vector basemap",
    });
  }
  if (!catalog.sources.some((source) =>
    source.role === "LIDAR_DEM" && source.resolutionClass === "BASE")) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["sources"],
      message: "catalog v2 requires a BASE terrain source",
    });
  }
  const hasTrails = catalog.sources.some((source) => source.role === "TRAIL_OVERLAY");
  if (hasTrails !== (catalog.trailRoutingGraph !== undefined)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["trailRoutingGraph"],
      message: "trail rendering and routing graph bindings must be published together",
    });
  }
});
export type RockdevMapCatalogV2 = z.infer<typeof RockdevMapCatalogV2Schema>;

export const RockdevMapCatalogSchema = z.union([
  RockdevMapCatalogV2Schema,
  RockdevMapCatalogV1Schema,
]);
export type RockdevMapCatalog = z.infer<typeof RockdevMapCatalogSchema>;
export type RockdevMapSource = RockdevMapSourceV1 | RockdevMapSourceV2;

export const RockdevDetectorCandidateV1Schema = z.object({
  candidateId: UuidSchema,
  location: GeoJsonPointSchema,
  footprint: RockdevGeoJsonPolygonSchema,
  candidateKind: z.enum(["BOULDER_CLUSTER", "CLIFF_OUTCROP", "TALUS"]),
  heuristicScore: z.number().min(0).max(1),
  modelScore: z.number().min(0).max(1),
  ensembleScore: z.number().min(0).max(1),
  reasonCodes: z.array(z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u)).min(1).max(32),
}).strict();
export type RockdevDetectorCandidateV1 = z.infer<typeof RockdevDetectorCandidateV1Schema>;

export const RockdevDetectorRunImportV1Schema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal(ROCKDEV_DETECTOR_RUN_CONTRACT),
  runId: UuidSchema,
  mode: z.enum(["SHADOW", "AUTO_CREATE"]),
  regionId: NonEmptyIdentifierSchema,
  sourceReleaseId: UuidSchema,
  sourceProvider: z.string().trim().min(1).max(120),
  sourceDataset: z.string().trim().min(1).max(240),
  sourceManifestSha256: Sha256Schema,
  mapCatalogVersion: NonEmptyIdentifierSchema,
  modelVersion: NonEmptyIdentifierSchema,
  modelSha256: Sha256Schema,
  labelSetSha256: Sha256Schema,
  generatedAt: IsoDateTimeSchema,
  validation: z.object({
    sampleSize: z.number().int().nonnegative().max(1_000_000),
    truePositives: z.number().int().nonnegative().max(1_000_000),
    precision: z.number().min(0).max(1),
  }).strict(),
  thresholds: z.object({
    heuristic: z.number().min(0).max(1),
    model: z.number().min(0).max(1),
    ensemble: z.number().min(0).max(1),
  }).strict(),
  candidates: z.array(RockdevDetectorCandidateV1Schema).max(25_000),
  manifestSha256: Sha256Schema,
}).strict().superRefine((run, context) => {
  if (run.validation.truePositives > run.validation.sampleSize) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["validation", "truePositives"],
      message: "true positives cannot exceed the validation sample",
    });
  }
  const calculatedPrecision = run.validation.sampleSize === 0
    ? 0
    : run.validation.truePositives / run.validation.sampleSize;
  if (Math.abs(calculatedPrecision - run.validation.precision) > 1e-12) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["validation", "precision"],
      message: "declared precision differs from the validation counts",
    });
  }
  if (
    run.mode === "AUTO_CREATE" &&
    (run.validation.sampleSize < 100 || run.validation.precision < 0.75)
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["mode"],
      message: "automatic creation requires at least 100 labels and 75% precision",
    });
  }
  const candidateIds = new Set<string>();
  for (const [index, candidate] of run.candidates.entries()) {
    if (candidateIds.has(candidate.candidateId)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["candidates", index, "candidateId"],
        message: "candidate IDs must be unique within a run",
      });
    }
    candidateIds.add(candidate.candidateId);
    if (
      candidate.heuristicScore < run.thresholds.heuristic ||
      candidate.modelScore < run.thresholds.model ||
      candidate.ensembleScore < run.thresholds.ensemble
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["candidates", index],
        message: "published candidates must pass every declared detector threshold",
      });
    }
  }
});
export type RockdevDetectorRunImportV1 = z.infer<typeof RockdevDetectorRunImportV1Schema>;

export const RockdevDetectorRunImportResponseSchema = z.object({
  runId: UuidSchema,
  replayed: z.boolean(),
  shadowed: z.number().int().nonnegative(),
  suppressed: z.number().int().nonnegative(),
  promoted: z.number().int().nonnegative(),
  held: z.number().int().nonnegative().default(0),
}).strict();
export type RockdevDetectorRunImportResponse = z.infer<
  typeof RockdevDetectorRunImportResponseSchema
>;

export const RockdevDetectorSourceApprovalRequestSchema = z.object({
  sourceReleaseId: UuidSchema,
  regionId: NonEmptyIdentifierSchema,
  provider: z.string().trim().min(1).max(120),
  dataset: z.string().trim().min(1).max(240),
  manifestSha256: Sha256Schema,
  firstObservedAt: IsoDateTimeSchema,
  reason: z.string().trim().min(1).max(2_000),
}).strict();
export type RockdevDetectorSourceApprovalRequest = z.infer<
  typeof RockdevDetectorSourceApprovalRequestSchema
>;

export const RockdevDetectorSourceApprovalResponseSchema = z.object({
  approvalId: UuidSchema,
  sourceReleaseId: UuidSchema,
  approvedAt: IsoDateTimeSchema,
  replayed: z.boolean(),
}).strict();
export type RockdevDetectorSourceApprovalResponse = z.infer<
  typeof RockdevDetectorSourceApprovalResponseSchema
>;

export const RockdevDetectorContinuationRequestSchema = z.object({
  reason: z.string().trim().min(1).max(2_000),
}).strict();
export type RockdevDetectorContinuationRequest = z.infer<
  typeof RockdevDetectorContinuationRequestSchema
>;

export const RockdevDetectorReviewLabelSchema = z.enum(["POSITIVE", "NEGATIVE", "UNSURE"]);
export const RockdevDetectorCandidateReviewRequestSchema = z.object({
  candidateId: UuidSchema,
  label: RockdevDetectorReviewLabelSchema,
  note: z.string().trim().max(2_000).optional(),
  photoObjectId: UuidSchema.optional(),
}).strict();
export type RockdevDetectorCandidateReviewRequest = z.infer<
  typeof RockdevDetectorCandidateReviewRequestSchema
>;

export const RockdevDetectorCandidateReviewResponseSchema = z.object({
  candidateId: UuidSchema,
  actorUserId: UuidSchema,
  label: RockdevDetectorReviewLabelSchema,
  needsAdjudication: z.boolean(),
  reviewedAt: IsoDateTimeSchema,
  replayed: z.boolean(),
}).strict();
export type RockdevDetectorCandidateReviewResponse = z.infer<
  typeof RockdevDetectorCandidateReviewResponseSchema
>;

export const RockdevDetectorReviewQueueItemSchema = z.object({
  candidateId: UuidSchema,
  runId: UuidSchema,
  location: GeoJsonPointSchema,
  candidateKind: z.enum(["BOULDER_CLUSTER", "CLIFF_OUTCROP", "TALUS"]),
  ensembleScore: z.number().min(0).max(1),
  reasonCodes: z.array(z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u)).min(1).max(32),
  independentReviewCount: z.number().int().nonnegative(),
}).strict();
export const RockdevDetectorReviewQueueResponseSchema = z.object({
  candidates: z.array(RockdevDetectorReviewQueueItemSchema).max(100),
}).strict();
export type RockdevDetectorReviewQueueResponse = z.infer<
  typeof RockdevDetectorReviewQueueResponseSchema
>;

export const RockdevDetectorCandidateAdjudicationRequestSchema = z.object({
  candidateId: UuidSchema,
  label: RockdevDetectorReviewLabelSchema,
  reason: z.string().trim().min(1).max(2_000),
}).strict();
export const RockdevDetectorCandidateAdjudicationResponseSchema = z.object({
  candidateId: UuidSchema,
  actorUserId: UuidSchema,
  label: RockdevDetectorReviewLabelSchema,
  adjudicatedAt: IsoDateTimeSchema,
  replayed: z.boolean(),
}).strict();
export type RockdevDetectorCandidateAdjudicationRequest = z.infer<
  typeof RockdevDetectorCandidateAdjudicationRequestSchema
>;
export type RockdevDetectorCandidateAdjudicationResponse = z.infer<
  typeof RockdevDetectorCandidateAdjudicationResponseSchema
>;

export const RockdevDetectorActivationRequestSchema = z.object({
  shadowRunId: UuidSchema,
  reason: z.string().trim().min(1).max(2_000),
}).strict();
export type RockdevDetectorActivationRequest = z.infer<
  typeof RockdevDetectorActivationRequestSchema
>;

export const RockdevDetectorActivationResponseSchema = z.object({
  activationId: UuidSchema,
  shadowRunId: UuidSchema,
  regionId: NonEmptyIdentifierSchema,
  sourceReleaseId: UuidSchema,
  modelVersion: NonEmptyIdentifierSchema,
  activatedAt: IsoDateTimeSchema,
  replayed: z.boolean(),
}).strict();
export type RockdevDetectorActivationResponse = z.infer<
  typeof RockdevDetectorActivationResponseSchema
>;

export const RockdevDetectionProvenanceV1Schema = z.object({
  siteId: UuidSchema,
  candidateId: UuidSchema,
  runId: UuidSchema,
  regionId: NonEmptyIdentifierSchema,
  sourceReleaseId: UuidSchema,
  modelVersion: NonEmptyIdentifierSchema,
  candidateKind: z.enum(["BOULDER_CLUSTER", "CLIFF_OUTCROP", "TALUS"]),
  confidence: z.number().min(0).max(1),
  reasonCodes: z.array(z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u)).min(1).max(32),
  generatedAt: IsoDateTimeSchema,
}).strict();
export type RockdevDetectionProvenanceV1 = z.infer<
  typeof RockdevDetectionProvenanceV1Schema
>;

export const RockdevDetectionProvenanceResponseSchema = z.object({
  detections: z.array(RockdevDetectionProvenanceV1Schema).max(200),
}).strict();
export type RockdevDetectionProvenanceResponse = z.infer<
  typeof RockdevDetectionProvenanceResponseSchema
>;
