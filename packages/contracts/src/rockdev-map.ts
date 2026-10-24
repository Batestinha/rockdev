import {AuthorityRouteSnapshotSchema} from './rockdev-authority-routes.js';
import {NavigationDatasetSchema} from './rockdev-navigation.js';
import {canonicalJson} from './canonical-json.js';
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
export const ROCKDEV_MAP_CATALOG_V3_CONTRACT = "topomare.rockdev.map-catalog.v3" as const;
export const ROCKDEV_GEOSPATIAL_DEPLOYMENT_V3_CONTRACT =
  "topomare.rockdev.geospatial-deployment.v3" as const;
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

export const RockdevTrailRoutingGraphV2Schema=z.object({
  contract:z.literal("topomare.rockdev.trail-routing-graph.v2"),graphVersion:NonEmptyIdentifierSchema,
  sourceSnapshot:IsoDateTimeSchema,coverage:RockdevGeoJsonAreaSchema,
  shards:z.array(RockdevTrailRoutingGraphV1Schema.extend({shardId:NonEmptyIdentifierSchema})).min(1).max(4096),
}).strict().superRefine((graph,context)=>{
  if(new Set(graph.shards.map(s=>s.shardId)).size!==graph.shards.length)context.addIssue({code:"custom",message:"Routing shard IDs must be unique"});
  if(graph.shards.some(s=>s.graphVersion!==graph.graphVersion||s.sourceSnapshot!==graph.sourceSnapshot))context.addIssue({code:"custom",message:"Routing shards must share the source snapshot and algorithm"});
});
export type RockdevTrailRoutingGraphV2=z.infer<typeof RockdevTrailRoutingGraphV2Schema>;
export type RockdevCurrentTrailRoutingGraph=RockdevTrailRoutingGraphV1|RockdevTrailRoutingGraphV2;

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

export const RockdevMapSourceRoleV3Schema = z.enum([
  "VECTOR_BASEMAP",
  "IMAGERY_BASEMAP",
  "LIDAR_DEM",
  "LIDAR_SLOPE",
  "LIDAR_CONTOURS",
  "TRAIL_OVERLAY",
  "GEOLOGY_OVERLAY",
]);
export type RockdevMapSourceRoleV3 = z.infer<typeof RockdevMapSourceRoleV3Schema>;

export const RockdevMapUseRestrictionSchema = z.enum(["NON_COMMERCIAL"]);
export const RockdevMapSourceRightsV3Schema = z.object({
  viewAllowed: z.literal(true),
  offlineAllowed: z.boolean(),
  analysisAllowed: z.boolean(),
  redistributionAllowed: z.boolean(),
  licenseUrl: CredentialFreeHttpsUrlSchema,
  reviewedAt: IsoDateTimeSchema,
  basisSha256: Sha256Schema,
  useRestrictions: z.array(RockdevMapUseRestrictionSchema).max(1),
}).strict().superRefine((rights, context) => {
  if (rights.offlineAllowed && !rights.redistributionAllowed) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["offlineAllowed"],
      message: "offline map packs require redistribution rights",
    });
  }
  if (new Set(rights.useRestrictions).size !== rights.useRestrictions.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["useRestrictions"],
      message: "map use restrictions must be unique",
    });
  }
});

const MapSourceCommonV3 = {
  sourceId: NonEmptyIdentifierSchema,
  sourceVersion: NonEmptyIdentifierSchema,
  title: z.string().trim().min(1).max(120),
  role: RockdevMapSourceRoleV3Schema,
  regionId: NonEmptyIdentifierSchema.optional(),
  coverage: RockdevGeoJsonAreaSchema,
  minimumZoom: z.number().int().min(0).max(19),
  maximumZoom: z.number().int().min(0).max(19),
  defaultPriority: z.number().int().min(0).max(1_000),
  attribution: AttributionSchema,
  rights: RockdevMapSourceRightsV3Schema,
};

const HostedArchiveCommonV3 = {
  archiveUrl: PmtilesUrlSchema,
  archiveSha256: Sha256Schema,
  archiveByteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
};

const VectorPmtilesSourceV3Schema = z.object({
  ...MapSourceCommonV3,
  ...HostedArchiveCommonV3,
  kind: z.literal("VECTOR_PMTILES"),
  role: z.enum(["VECTOR_BASEMAP", "LIDAR_CONTOURS"]),
  vectorSchema: z.enum(["OPENMAPTILES", "PROTOMAPS"]).optional(),
  sourceLayer: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u).optional(),
}).strict();

const VectorTrailsPmtilesSourceV3Schema = z.object({
  ...MapSourceCommonV3,
  ...HostedArchiveCommonV3,
  kind: z.literal("VECTOR_TRAILS_PMTILES"),
  role: z.literal("TRAIL_OVERLAY"),
  sourceLayer: z.literal("trails"),
  junctionSourceLayer: z.literal("trail_junctions"),
  sourceSnapshot: IsoDateTimeSchema,
}).strict();

const RasterPmtilesSourceV3Schema = z.object({
  ...MapSourceCommonV3,
  ...HostedArchiveCommonV3,
  kind: z.literal("RASTER_PMTILES"),
  role: z.enum(["IMAGERY_BASEMAP", "LIDAR_SLOPE"]),
  tileSize: z.union([z.literal(256), z.literal(512)]),
  format: z.enum(["WEBP", "PNG", "JPEG"]),
}).strict();

const GeologyPmtilesSourceV3Schema = z.object({
  ...MapSourceCommonV3,
  ...HostedArchiveCommonV3,
  kind: z.literal("GEOLOGY_RASTER_PMTILES"),
  role: z.literal("GEOLOGY_OVERLAY"),
  tileSize: z.literal(256),
  format: z.literal("PNG"),
  initialOpacity: z.literal(0.55),
  initiallyVisible: z.literal(false),
  lneg: z.object({
    sheet: z.literal("38-B"),
    scaleDenominator: z.literal(50_000),
    publicationYear: z.number().int().min(1800).max(2200),
    sourceCrs: z.literal("EPSG:3763"),
    georeference: z.object({
      method: z.literal("JGW_AFFINE"),
      imageSha256: Sha256Schema,
      worldFileSha256: Sha256Schema,
      clippedCoverageSha256: Sha256Schema,
    }).strict(),
    officialMetadataUrl: CredentialFreeHttpsUrlSchema,
  }).strict(),
}).strict().superRefine((source, context) => {
  if (!source.rights.useRestrictions.includes("NON_COMMERCIAL")) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["rights", "useRestrictions"],
      message: "LNEG geology is restricted to non-commercial use",
    });
  }
});

const CompositeImagerySourceV3Schema = z.object({
  ...MapSourceCommonV3,
  ...HostedArchiveCommonV3,
  kind: z.literal("COMPOSITE_IMAGERY"),
  role: z.literal("IMAGERY_BASEMAP"),
  tileSize: z.literal(256),
  format: z.literal("WEBP"),
  online: CompositeImageryOnlineV2Schema,
}).strict();

export const RockdevTerrainPurposeSchema = z.enum(["ANALYSIS", "VISUALIZATION", "BOTH"]);

const RasterDemPmtilesSourceV3Schema = z.object({
  ...MapSourceCommonV3,
  ...HostedArchiveCommonV3,
  kind: z.literal("RASTER_DEM_PMTILES"),
  role: z.literal("LIDAR_DEM"),
  encoding: z.literal("terrarium"),
  tileSize: z.union([z.literal(256), z.literal(512)]),
  verticalDatum: z.literal("CASCAIS_HEIGHT"),
  resolutionClass: z.enum(["BASE", "DETAIL", "RENDER"]),
  nativeResolutionMetres: z.number().positive().max(100),
  terrainPurpose: RockdevTerrainPurposeSchema,
  displayExaggeration: z.number().min(0.1).max(4).optional(),
  derivation: z.object({
    algorithm: z.literal("BILATERAL_SIGMA1_RANGE1_5_RADIUS3_TERRARIUM_V2"),
    sourceReleaseId: NonEmptyIdentifierSchema,
    sourceSha256: Sha256Schema,
    receiptSha256: Sha256Schema,
  }).strict().optional(),
}).strict().superRefine((source, context) => {
  const displayCapable = source.terrainPurpose !== "ANALYSIS";
  if (displayCapable !== (source.displayExaggeration !== undefined)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["displayExaggeration"],
      message: "display-capable terrain requires an explicit exaggeration",
    });
  }
  if ((source.resolutionClass === "RENDER") !== (source.derivation !== undefined)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["derivation"],
      message: "render terrain must bind its immutable smoothing derivation",
    });
  }
});

const XyzRasterSourceV3Schema = z.object({
  ...MapSourceCommonV3,
  kind: z.literal("XYZ_RASTER"),
  role: z.literal("IMAGERY_BASEMAP"),
  urlTemplate: XyzUrlTemplateSchema,
  tileSize: z.union([z.literal(256), z.literal(512)]),
  rights: RockdevMapSourceRightsV3Schema.refine(
    (rights) => !rights.offlineAllowed && !rights.redistributionAllowed,
    "browser-direct XYZ sources must be online-only",
  ),
}).strict();

const WmsRasterSourceV3Schema = z.object({
  ...MapSourceCommonV3,
  kind: z.literal("WMS_RASTER"),
  role: z.literal("IMAGERY_BASEMAP"),
  baseUrl: CredentialFreeHttpsBaseUrlSchema,
  version: z.literal("1.1.1"),
  spatialReference: z.literal("EPSG:3857"),
  layers: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._,:-]{0,511}$/u),
  styles: z.string().regex(/^[A-Za-z0-9._,:-]{0,511}$/u).default(""),
  format: z.enum(["image/png", "image/jpeg"]),
  tileSize: z.union([z.literal(256), z.literal(512)]),
  rights: RockdevMapSourceRightsV3Schema.refine(
    (rights) => !rights.offlineAllowed && !rights.redistributionAllowed,
    "browser-direct WMS sources must be online-only",
  ),
}).strict();

export const RockdevMapSourceV3Schema = z.union([
  VectorPmtilesSourceV3Schema,
  VectorTrailsPmtilesSourceV3Schema,
  GeologyPmtilesSourceV3Schema,
  RasterPmtilesSourceV3Schema,
  CompositeImagerySourceV3Schema,
  RasterDemPmtilesSourceV3Schema,
  XyzRasterSourceV3Schema,
  WmsRasterSourceV3Schema,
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
});
export type RockdevMapSourceV3 = z.infer<typeof RockdevMapSourceV3Schema>;

export const RockdevMapCatalogV3Schema = z.object({
  schemaVersion: z.literal(3),
  contract: z.literal(ROCKDEV_MAP_CATALOG_V3_CONTRACT),
  catalogVersion: NonEmptyIdentifierSchema,
  generatedAt: IsoDateTimeSchema,
  areas: z.object({
    park: RockdevGeoJsonAreaSchema,
    land: RockdevGeoJsonAreaSchema,
    acquisition: RockdevGeoJsonAreaSchema,
    terrainSupport: RockdevGeoJsonAreaSchema,
  }).strict(),
  sources: z.array(RockdevMapSourceV3Schema).min(1).max(100),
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
  const requiredRoles: RockdevMapSourceRoleV3[] = [
    "VECTOR_BASEMAP", "IMAGERY_BASEMAP", "TRAIL_OVERLAY",
  ];
  for (const role of requiredRoles) {
    if (!catalog.sources.some((source) => source.role === role)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["sources"], message: `catalog v3 requires ${role}` });
    }
  }
  const terrain = catalog.sources.filter((source) => source.role === "LIDAR_DEM");
  if (!terrain.some((source) => source.terrainPurpose === "ANALYSIS" || source.terrainPurpose === "BOTH") ||
      !terrain.some((source) => source.terrainPurpose === "VISUALIZATION" || source.terrainPurpose === "BOTH")) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["sources"],
      message: "catalog v3 requires both analytical and display-capable terrain",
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
export type RockdevMapCatalogV3 = z.infer<typeof RockdevMapCatalogV3Schema>;

export const RockdevGeospatialDerivationReceiptV3Schema = z.object({
  receiptId: UuidSchema,
  kind: z.enum(["IMAGERY_OVERVIEW", "GEOLOGY_RASTER", "TERRAIN_RENDER", "ACCESS_WAYS", "MAP_PACK"]),
  toolImageDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  inputs: z.array(z.object({ artifactId: NonEmptyIdentifierSchema, sha256: Sha256Schema }).strict()).min(1).max(100),
  outputs: z.array(z.object({ artifactId: NonEmptyIdentifierSchema, sha256: Sha256Schema }).strict()).min(1).max(100),
  parametersSha256: Sha256Schema,
  receiptSha256: Sha256Schema,
}).strict();

export const RockdevGeospatialDeploymentV3Schema = z.object({
  schemaVersion: z.literal(3),
  contract: z.literal(ROCKDEV_GEOSPATIAL_DEPLOYMENT_V3_CONTRACT),
  deploymentId: UuidSchema,
  environment: z.enum(["STAGING", "PRODUCTION"]),
  usageClass: z.enum(["COMMERCIAL", "NON_COMMERCIAL"]),
  publicMapOrigin: CredentialFreeHttpsUrlSchema.refine(
    (value) => new URL(value).origin === value,
    "public map origin must be one exact HTTPS origin",
  ),
  previousCatalogVersion: NonEmptyIdentifierSchema,
  changedCatalogIds: z.array(NonEmptyIdentifierSchema).min(1).max(100),
  changedArtifactIds: z.array(NonEmptyIdentifierSchema).min(1).max(100),
  catalog: RockdevMapCatalogV3Schema,
  artifacts: z.array(z.object({
    artifactId: NonEmptyIdentifierSchema,
    sourceId: NonEmptyIdentifierSchema,
    acquisitionUrl: CredentialFreeHttpsUrlSchema,
    fileName: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/u),
    sha256: Sha256Schema,
    byteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  }).strict()).min(9).max(10),
  derivationReceipts: z.array(RockdevGeospatialDerivationReceiptV3Schema).min(1).max(100),
  generatedAt: IsoDateTimeSchema,
}).strict().superRefine((deployment, context) => {
  const artifactIds = new Set(deployment.artifacts.map((artifact) => artifact.artifactId));
  const artifactSourceIds = new Set(deployment.artifacts.map((artifact) => artifact.sourceId));
  if (artifactIds.size !== deployment.artifacts.length ||
      artifactSourceIds.size !== deployment.artifacts.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["artifacts"], message: "hosted artifact and source IDs must be unique" });
  }
  for (const [index, artifactId] of deployment.changedArtifactIds.entries()) {
    if (!artifactIds.has(artifactId)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["changedArtifactIds", index], message: "changed artifact is absent from deployment inventory" });
    }
  }
  const containsLneg = deployment.catalog.sources.some((source) => source.role === "GEOLOGY_OVERLAY");
  if (containsLneg && deployment.usageClass !== "NON_COMMERCIAL") {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["usageClass"], message: "deployments containing LNEG data must be non-commercial" });
  }
  const catalogIds = new Set(deployment.catalog.sources.map((source) => source.sourceId));
  if (deployment.catalog.trailRoutingGraph) catalogIds.add("arrabida-trail-routing");
  if (new Set(deployment.changedCatalogIds).size !== deployment.changedCatalogIds.length ||
      deployment.changedCatalogIds.some((sourceId) => !catalogIds.has(sourceId)) ||
      deployment.catalog.catalogVersion === deployment.previousCatalogVersion) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["changedCatalogIds"], message: "changed catalog IDs must be unique current bindings in a new catalog version" });
  }
  if (new Set(deployment.changedArtifactIds).size !== deployment.changedArtifactIds.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["changedArtifactIds"], message: "changed artifact IDs must be unique" });
  }
  const expectedSourceIds = new Set<string>();
  for (const [index, source] of deployment.catalog.sources.entries()) {
    if (!("archiveUrl" in source)) continue;
    expectedSourceIds.add(source.sourceId);
    const artifact = deployment.artifacts.find((candidate) => candidate.sourceId === source.sourceId);
    if (!artifact || artifact.sha256 !== source.archiveSha256 ||
        artifact.byteSize !== source.archiveByteSize ||
        new URL(source.archiveUrl).origin !== deployment.publicMapOrigin ||
        new URL(source.archiveUrl).pathname !== `/maps/${artifact.fileName}` ||
        artifact.acquisitionUrl !== `${deployment.publicMapOrigin}/acquisition/${artifact.fileName}`) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["catalog", "sources", index], message: "hosted v3 catalog source is not bound to its exact acquisition artifact" });
    }
  }
  if (deployment.catalog.trailRoutingGraph) {
    expectedSourceIds.add("arrabida-trail-routing");
    const graph = deployment.catalog.trailRoutingGraph;
    const artifact = deployment.artifacts.find((candidate) => candidate.sourceId === "arrabida-trail-routing");
    if (!artifact || artifact.sha256 !== graph.archiveSha256 || artifact.byteSize !== graph.archiveByteSize ||
        new URL(graph.archiveUrl).origin !== deployment.publicMapOrigin ||
        new URL(graph.archiveUrl).pathname !== `/maps/${artifact.fileName}` ||
        artifact.acquisitionUrl !== `${deployment.publicMapOrigin}/acquisition/${artifact.fileName}`) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["catalog", "trailRoutingGraph"], message: "v3 routing graph is not bound to its exact acquisition artifact" });
    }
  }
  for (const [index, artifact] of deployment.artifacts.entries()) {
    if (!expectedSourceIds.has(artifact.sourceId)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["artifacts", index], message: "v3 acquisition artifact has no hosted catalog binding" });
    }
  }
});
export type RockdevGeospatialDeploymentV3 = z.infer<
  typeof RockdevGeospatialDeploymentV3Schema
>;

// Coverage is a data-provider boundary, independent of the optional place tree.
export const RockdevCoverageStateSchema = z.enum(["UNAVAILABLE", "QUEUED", "PROCESSING", "READY", "FAILED"]);
export const RockdevTerritorySchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,239}$/u);
export const RockdevCoverageV4Schema = z.object({
  sourceId: NonEmptyIdentifierSchema,
  sourceVersion: NonEmptyIdentifierSchema,
  title: z.string().trim().min(1).max(240),
  territory: RockdevTerritorySchema,
  product: z.enum(["ORTHOPHOTO", "DTM", "DSM", "VECTOR", "TRAILS", "ROUTING", "GEOLOGY"]),
  coverage: RockdevGeoJsonAreaSchema,
  acquiredAt: IsoDateTimeSchema.nullable(),
  datePrecision:z.enum(["YEAR","MONTH","DAY","INSTANT","UNKNOWN"]).default("INSTANT"),
  resolutionMetres: z.number().positive().max(1000).nullable(),
  horizontalCrs: z.string().regex(/^(EPSG:[0-9]{4,6}|CRS:84)$/u),
  verticalDatum: z.string().min(1).max(120).nullable(),
  attribution: AttributionSchema,
  rights: RockdevMapSourceRightsV3Schema,
  metadataUrl: CredentialFreeHttpsUrlSchema,
  minimumZoom: z.number().int().min(0).max(24),
  maximumZoom: z.number().int().min(0).max(24),
  state: RockdevCoverageStateSchema,
  stateReason: z.string().min(1).max(500).nullable(),
  detectorEligible: z.boolean(),
  online: z.object({
    kind: z.literal("WMS_RASTER"),
    baseUrl: CredentialFreeHttpsBaseUrlSchema,
    version: z.enum(["1.1.1", "1.3.0"]),
    spatialReference: z.enum(["EPSG:3857", "CRS:84", "EPSG:4326"]),
    layers: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._,: -]{0,511}$/u),
    styles: z.string().regex(/^[A-Za-z0-9._,: -]{0,511}$/u).default(""),
    format: z.enum(["image/png", "image/jpeg"]),
    tileSize: z.literal(256),
    minimumZoom: z.number().int().min(0).max(24).optional(),
    maximumZoom: z.number().int().min(0).max(24).optional(),
  }).strict().optional(),
  hosted: z.array(z.object({
    ...HostedArchiveCommonV3,
    coverage: RockdevGeoJsonAreaSchema,
    minimumZoom: z.number().int().min(0).max(24),
    maximumZoom: z.number().int().min(0).max(24),
  }).strict()).max(100).default([]),
}).strict().superRefine((source, context) => {
  if (source.minimumZoom > source.maximumZoom) context.addIssue({ code: "custom", message: "invalid zoom range" });
  if((source.online?.minimumZoom??0)>(source.online?.maximumZoom??24))context.addIssue({code:'custom',message:'invalid online zoom range'});
  if (source.detectorEligible && (source.product !== "DTM" || !source.verticalDatum ||
      source.resolutionMetres === null || source.resolutionMetres > 2 || !source.rights.analysisAllowed)) {
    context.addIssue({ code: "custom", path: ["detectorEligible"], message: "fine terrain detection requires a licensed DTM of at most 2 m with a declared vertical datum" });
  }
  if (source.hosted.length && !source.rights.redistributionAllowed) {
    context.addIssue({ code: "custom", message: "hosted data requires redistribution rights" });
  }
});
export type RockdevCoverageV4 = z.infer<typeof RockdevCoverageV4Schema>;
export const RockdevCoverageResponseV4Schema=z.object({
  schemaVersion:z.literal(4),contract:z.literal("topomare.rockdev.coverage.v4"),catalogVersion:NonEmptyIdentifierSchema,
  coverage:z.array(RockdevCoverageV4Schema).max(10000),
  controls:z.array(z.object({territory:RockdevTerritorySchema,paused:z.boolean(),priority:z.number().int().min(0).max(100)}).strict()).max(1000),
  health:z.array(z.object({source_id:NonEmptyIdentifierSchema,last_success_at:IsoDateTimeSchema.nullable(),last_failure_at:IsoDateTimeSchema.nullable(),
    failure_code:z.string().max(120).nullable(),retry_after:IsoDateTimeSchema.nullable()}).strict()).max(10000),
}).strict();
export type RockdevCoverageResponseV4=z.infer<typeof RockdevCoverageResponseV4Schema>;

const CoverageWorkCountsSchema=z.object({
  total:z.number().int().nonnegative(),completed:z.number().int().nonnegative(),
  active:z.number().int().nonnegative(),failed:z.number().int().nonnegative(),
  lastProgressAt:IsoDateTimeSchema.nullable(),
}).strict();
export const RockdevCoverageStatusV4Schema=z.object({
  schemaVersion:z.literal(4),contract:z.literal('topomare.rockdev.coverage-status.v4'),catalogVersion:NonEmptyIdentifierSchema,
  controls:RockdevCoverageResponseV4Schema.shape.controls,health:RockdevCoverageResponseV4Schema.shape.health,
  territories:z.array(CoverageWorkCountsSchema.extend({territory:RockdevTerritorySchema})).max(1000),
  acquisition:CoverageWorkCountsSchema.extend({unavailable:z.number().int().nonnegative()}),
  viewport:z.object({state:z.enum(['UNCONFIGURED','QUEUED','ACQUIRING','SCANNING','PROCESSED','PAUSED']),
    total:z.number().int().nonnegative(),completed:z.number().int().nonnegative(),
    acquisitionTotal:z.number().int().nonnegative(),acquisitionCompleted:z.number().int().nonnegative(),
  }).strict().nullable(),
}).strict();
export type RockdevCoverageStatusV4=z.infer<typeof RockdevCoverageStatusV4Schema>;

const NationalImagerySourceSchema = z.object({
  ...MapSourceCommonV3,
  minimumZoom: z.number().int().min(0).max(24),
  maximumZoom: z.number().int().min(0).max(24),
  kind: z.literal("XYZ_RASTER"),
  role: z.literal("IMAGERY_BASEMAP"),
  urlTemplate: XyzUrlTemplateSchema,
  tileSize: z.literal(256),
  mosaic: z.literal(true),
}).strict();
const NationalDemSourceSchema = RasterDemPmtilesSourceV3Schema.innerType().extend({
  minimumZoom: z.number().int().min(0).max(24),
  maximumZoom: z.number().int().min(0).max(24),
  verticalDatum: z.string().min(1).max(120),
  terrainModel: z.enum(["DTM", "DSM"]),
  derivation: RasterDemPmtilesSourceV3Schema.innerType().shape.derivation.unwrap().extend({
    algorithm:z.enum(["BILATERAL_SIGMA1_RANGE1_5_RADIUS3_TERRARIUM_V2","DGT_MDT10_MAINLAND_DISPLAY_V1"]),
  }).optional(),
}).superRefine((source, context) => {
  if (source.terrainModel === "DSM" && source.terrainPurpose !== "VISUALIZATION") {
    context.addIssue({ code: "custom", message: "DSM is visualization-only" });
  }
  if (source.terrainPurpose !== "ANALYSIS" && source.displayExaggeration === undefined) {
    context.addIssue({ code: "custom", message: "display terrain requires an explicit exaggeration" });
  }
  if ((source.resolutionClass === "RENDER") !== (source.derivation !== undefined)) {
    context.addIssue({ code: "custom", message: "render terrain requires its smoothing derivation" });
  }
  if(source.derivation?.algorithm==="DGT_MDT10_MAINLAND_DISPLAY_V1"&&
    (source.terrainPurpose!=="VISUALIZATION"||source.terrainModel!=="DTM"||source.nativeResolutionMetres!==10||
      source.minimumZoom!==0||source.maximumZoom!==14||source.displayExaggeration!==1))
    context.addIssue({code:"custom",message:"Mainland topographic terrain is display-only 10 m DTM at zooms 0–14 without exaggeration"});
});
export const RockdevMapSourceV4Schema = z.union([
  NationalImagerySourceSchema, NationalDemSourceSchema, RockdevMapSourceV3Schema,
]);
export type RockdevMapSourceV4 = z.infer<typeof RockdevMapSourceV4Schema>;
export const RockdevMapCatalogV4Schema = z.object({
  schemaVersion: z.literal(4),
  contract: z.literal("topomare.rockdev.map-catalog.v4"),
  catalogVersion: NonEmptyIdentifierSchema,
  generatedAt: IsoDateTimeSchema,
  territory: RockdevGeoJsonAreaSchema,
  use: z.literal("NON_COMMERCIAL"),
  coverage: z.array(RockdevCoverageV4Schema).max(10000),
  sources: z.array(RockdevMapSourceV4Schema).min(1).max(1000),
  trailRoutingGraph: z.union([RockdevTrailRoutingGraphV1Schema,RockdevTrailRoutingGraphV2Schema]).optional(),
}).strict().superRefine((catalog, context) => {
  for (const key of ["coverage", "sources"] as const) {
    if (new Set(catalog[key].map(s => s.sourceId)).size !== catalog[key].length) {
      context.addIssue({ code: "custom", path: [key], message: "source IDs must be unique" });
    }
  }
});
export type RockdevMapCatalogV4 = z.infer<typeof RockdevMapCatalogV4Schema>;
export const OutdoorVectorSourceV1Schema=VectorPmtilesSourceV3Schema.extend({
  vectorSchema:z.literal('ROCKDEV_OUTDOOR_V1'),role:z.literal('VECTOR_BASEMAP'),
  outdoorContract:z.literal('topomare.rockdev.outdoor-vector.v1'),
  labelSchema:z.literal('topomare.rockdev.osm-labels.v1').optional(),
  osmTimestamp:IsoDateTimeSchema,sourceLayer:z.undefined().optional(),
}).strict();
export type OutdoorVectorSourceV1=z.infer<typeof OutdoorVectorSourceV1Schema>;
export const RockdevMapCatalogV5Schema=RockdevMapCatalogV4Schema.innerType().extend({
  schemaVersion:z.literal(5),contract:z.literal('topomare.rockdev.map-catalog.v5'),
  sources:z.array(z.union([OutdoorVectorSourceV1Schema,RockdevMapSourceV4Schema])).min(1).max(1000),
  navigationEnabled:z.boolean().default(false),trailRoutingGraph:z.undefined().optional(),navigationDatasets:z.array(NavigationDatasetSchema).max(1000).default([]),
}).strict().superRefine((catalog,context)=>{
  if(!catalog.sources.some(source=>!('outdoorContract' in source)))
    context.addIssue({code:'custom',message:'A legacy-compatible context source is required for v4 readers'});
  for(const key of ['coverage','sources'] as const)if(new Set(catalog[key].map(source=>source.sourceId)).size!==catalog[key].length)
    context.addIssue({code:'custom',path:[key],message:'Source IDs must be unique'});
  if(new Set(catalog.navigationDatasets.map(dataset=>dataset.datasetId)).size!==catalog.navigationDatasets.length)
    context.addIssue({code:'custom',message:'Navigation dataset IDs must be unique'});
});
export type RockdevMapCatalogV5=z.infer<typeof RockdevMapCatalogV5Schema>;
export const AuthorityRouteSourceSchema=VectorPmtilesSourceV3Schema.extend({
  role:z.literal('AUTHORITY_ROUTES'),vectorSchema:z.literal('ROCKDEV_AUTHORITY_ROUTES_V1'),sourceLayer:z.literal('authority_routes'),
  minimumZoom:z.literal(0),authorityRouteSnapshot:AuthorityRouteSnapshotSchema,
}).strict();
export type AuthorityRouteSource=z.infer<typeof AuthorityRouteSourceSchema>;
export const RockdevMapCatalogV6Schema=RockdevMapCatalogV5Schema.innerType().extend({
  schemaVersion:z.literal(6),contract:z.literal('topomare.rockdev.map-catalog.v6'),
  sources:z.array(z.union([AuthorityRouteSourceSchema,OutdoorVectorSourceV1Schema,RockdevMapSourceV4Schema])).min(1).max(1000),
}).strict().superRefine((catalog,context)=>{
  if(!catalog.sources.some(s=>s.role!=='AUTHORITY_ROUTES'&&!('outdoorContract' in s)))context.addIssue({code:'custom',message:'A legacy context source is required'});
  for(const key of ['coverage','sources'] as const)if(new Set(catalog[key].map(s=>s.sourceId)).size!==catalog[key].length)
    context.addIssue({code:'custom',path:[key],message:'Source IDs must be unique'});
  if(new Set(catalog.navigationDatasets.map(d=>d.datasetId)).size!==catalog.navigationDatasets.length)context.addIssue({code:'custom',message:'Navigation dataset IDs must be unique'});
  for(const source of catalog.sources)if(source.role==='AUTHORITY_ROUTES'&&source.sourceId!==`authority-routes-${source.authorityRouteSnapshot.sourceKey}`)
    context.addIssue({code:'custom',message:'Authority route identities must be source-qualified'});
});
export type RockdevMapCatalogV6=z.infer<typeof RockdevMapCatalogV6Schema>;
export const RockdevNationalMapCatalogSchema=z.union([RockdevMapCatalogV6Schema,RockdevMapCatalogV5Schema,RockdevMapCatalogV4Schema]);
export type RockdevNationalMapCatalog=z.infer<typeof RockdevNationalMapCatalogSchema>;
export function mapCatalogV4(catalog:RockdevNationalMapCatalog):RockdevMapCatalogV4 {
  if(catalog.schemaVersion===4)return catalog;
  const {navigationDatasets:_,navigationEnabled:__,...rest}=catalog;
  return RockdevMapCatalogV4Schema.parse({...rest,schemaVersion:4,contract:'topomare.rockdev.map-catalog.v4',
    sources:catalog.sources.filter(source=>source.role!=='AUTHORITY_ROUTES'&&!('outdoorContract' in source))});
}
export function mapCatalogV5(catalog:RockdevNationalMapCatalog):RockdevMapCatalogV5 {
  if(catalog.schemaVersion===5)return catalog;
  return RockdevMapCatalogV5Schema.parse({...catalog,schemaVersion:5,contract:'topomare.rockdev.map-catalog.v5',trailRoutingGraph:undefined,
    navigationEnabled:'navigationEnabled' in catalog?catalog.navigationEnabled:false,navigationDatasets:'navigationDatasets' in catalog?catalog.navigationDatasets:[],
    sources:catalog.sources.filter(source=>source.role!=='AUTHORITY_ROUTES')});
}
export type RockdevCurrentMapCatalog = RockdevMapCatalogV3 | RockdevMapCatalogV4 | RockdevMapCatalogV5 | RockdevMapCatalogV6;

export const RockdevGeospatialDeploymentV4Schema=RockdevGeospatialDeploymentV3Schema.innerType().extend({
  schemaVersion:z.literal(4),contract:z.literal("topomare.rockdev.geospatial-deployment.v4"),
  usageClass:z.literal("NON_COMMERCIAL"),catalog:RockdevMapCatalogV4Schema,
  changedCatalogIds:z.array(NonEmptyIdentifierSchema).min(1).max(8192),
  changedArtifactIds:z.array(NonEmptyIdentifierSchema).min(1).max(8192),
  artifacts:RockdevGeospatialDeploymentV3Schema.innerType().shape.artifacts.min(1).max(8192),
  derivationReceipts:z.array(RockdevGeospatialDerivationReceiptV3Schema).max(100),
  nationalDerivations:z.array(z.object({
    kind:z.enum(["NATIONAL_DSM","NATIONAL_TRAILS","NATIONAL_IMAGERY","MAINLAND_TOPOGRAPHIC_DISPLAY"]),receiptSha256:Sha256Schema,
    receipt:z.record(z.unknown()),outputs:z.array(z.object({artifactId:NonEmptyIdentifierSchema,sha256:Sha256Schema}).strict()).min(1).max(8192),
  }).strict()).min(1).max(100),
}).superRefine((deployment,context)=>{
  const bindings=new Map<string,{archiveUrl:string;archiveSha256:string;archiveByteSize:number}>();
  for(const source of deployment.catalog.sources)if("archiveUrl" in source)bindings.set(source.sourceId,source);
  for(const source of deployment.catalog.coverage)for(const [index,archive] of source.hosted.entries()) {
    if([...bindings.values()].some(binding=>binding.archiveUrl===archive.archiveUrl&&binding.archiveSha256===archive.archiveSha256&&binding.archiveByteSize===archive.archiveByteSize))continue;
    const id=index===0?source.sourceId:`${source.sourceId}-${index}`;
    if(bindings.has(id))context.addIssue({code:'custom',message:'Conflicting hosted coverage identity'});
    bindings.set(id,archive);
  }
  const graph=deployment.catalog.trailRoutingGraph;
  if(graph?.contract==="topomare.rockdev.trail-routing-graph.v2")for(const shard of graph.shards)bindings.set(shard.shardId,shard);
  else if(graph)bindings.set("arrabida-trail-routing",graph);
  const artifacts=new Map(deployment.artifacts.map(a=>[a.sourceId,a]));
  if(artifacts.size!==deployment.artifacts.length||new Set(deployment.artifacts.map(a=>a.artifactId)).size!==artifacts.size||bindings.size!==artifacts.size)context.addIssue({code:"custom",message:"Hosted bindings and artifact inventory must match exactly"});
  for(const [id,binding] of bindings) {
    const artifact=artifacts.get(id);
    if(!artifact||artifact.sha256!==binding.archiveSha256||artifact.byteSize!==binding.archiveByteSize||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}\.(pmtiles|pbf)$/u.test(artifact.fileName)||
      artifact.byteSize>64*1024**3||binding.archiveUrl!==`${deployment.publicMapOrigin}/maps/${artifact.fileName}`||
      artifact.acquisitionUrl!==`${deployment.publicMapOrigin}/acquisition/${artifact.fileName}`)context.addIssue({code:"custom",message:`Unbound national artifact: ${id}`});
  }
  const artifactIds=new Set(deployment.artifacts.map(a=>a.artifactId)),catalogIds=new Set([...bindings.keys(),...deployment.catalog.sources.map(s=>s.sourceId)]);
  for(const [values,available] of [[deployment.changedArtifactIds,artifactIds],[deployment.changedCatalogIds,catalogIds]] as const) {
    if(new Set(values).size!==values.length||values.some(id=>!available.has(id)))context.addIssue({code:"custom",message:"Changed IDs must be unique current bindings"});
  }
  if(deployment.previousCatalogVersion===deployment.catalog.catalogVersion)context.addIssue({code:"custom",message:"Publication requires a new catalog revision"});
  for(const derivation of deployment.nationalDerivations)for(const output of derivation.outputs) {
    if(!deployment.artifacts.some(a=>a.artifactId===output.artifactId&&a.sha256===output.sha256))context.addIssue({code:"custom",message:"National derivation output differs from the artifact inventory"});
  }
});
export type RockdevGeospatialDeploymentV4=z.infer<typeof RockdevGeospatialDeploymentV4Schema>;

// A retirement is a new deployment. The previous signed manifest remains
// immutable, and each withdrawn graph archive keeps its exact identity here.
export const RockdevGeospatialDeploymentV5Schema=RockdevGeospatialDeploymentV4Schema.innerType().extend({
  schemaVersion:z.literal(5),contract:z.literal("topomare.rockdev.geospatial-deployment.v5"),
  previousManifestSha256:Sha256Schema,
  retiredArtifacts:RockdevGeospatialDeploymentV3Schema.innerType().shape.artifacts.element.array().min(1).max(4096),
  changedArtifactIds:z.array(NonEmptyIdentifierSchema).min(1).max(8192),
}).superRefine((deployment,context)=>{
  if(deployment.catalog.trailRoutingGraph!==undefined)
    context.addIssue({code:'custom',message:'Retirement catalog must omit trail routing graphs'});
  const current=new Set(deployment.artifacts.map(a=>a.artifactId));
  const retired=new Set(deployment.retiredArtifacts.map(a=>a.artifactId));
  if(retired.size!==deployment.retiredArtifacts.length||deployment.retiredArtifacts.some(a=>
    current.has(a.artifactId)||!a.fileName.endsWith('.pbf')||
    a.acquisitionUrl!==`${deployment.publicMapOrigin}/acquisition/${a.fileName}`))
    context.addIssue({code:'custom',message:'Retired graph artifacts must be unique, scoped and absent from the current inventory'});
  if(deployment.changedArtifactIds.some(id=>!current.has(id)&&!retired.has(id))||
    !deployment.retiredArtifacts.every(a=>deployment.changedArtifactIds.includes(a.artifactId)))
    context.addIssue({code:'custom',message:'Every retired graph must be named as a changed artifact'});
  const available=new Set([...current,...retired]);
  for(const derivation of deployment.nationalDerivations)for(const output of derivation.outputs)
    if(!available.has(output.artifactId))context.addIssue({code:'custom',message:'Derivation output lacks current or retired evidence'});
});
export type RockdevGeospatialDeploymentV5=z.infer<typeof RockdevGeospatialDeploymentV5Schema>;

// Display detail and Valhalla data have separate identities and immutable bytes.
export const RockdevGeospatialDeploymentV6Schema=RockdevGeospatialDeploymentV5Schema.innerType().extend({
  schemaVersion:z.literal(6),contract:z.literal('topomare.rockdev.geospatial-deployment.v6'),catalog:RockdevMapCatalogV5Schema,
  retiredArtifacts:RockdevGeospatialDeploymentV5Schema.innerType().shape.retiredArtifacts.min(0),
  nationalDerivations:z.array(z.object({kind:z.enum(['NATIONAL_DSM','NATIONAL_TRAILS','NATIONAL_IMAGERY',
    'MAINLAND_TOPOGRAPHIC_DISPLAY','OUTDOOR_DISPLAY','VALHALLA_NAVIGATION']),receiptSha256:Sha256Schema,
    receipt:z.record(z.unknown()),outputs:z.array(z.object({artifactId:NonEmptyIdentifierSchema,sha256:Sha256Schema}).strict()).min(1).max(8192),
  }).strict()).min(1).max(100),
}).strict().superRefine((deployment,context)=>{
  const issue=(message:string)=>context.addIssue({code:'custom',message});
  const bindings=new Map<string,{archiveUrl:string;archiveSha256:string;archiveByteSize:number}>();
  for(const source of deployment.catalog.sources)if('archiveUrl' in source)bindings.set(source.sourceId,source);
  for(const coverage of deployment.catalog.coverage)for(const [i,archive] of coverage.hosted.entries()){
    if([...bindings.values()].some(b=>b.archiveUrl===archive.archiveUrl&&b.archiveSha256===archive.archiveSha256&&b.archiveByteSize===archive.archiveByteSize))continue;
    const id=i===0?coverage.sourceId:`${coverage.sourceId}-${i}`;
    if(bindings.has(id))issue('Conflicting hosted coverage identity');bindings.set(id,archive);
  }
  for(const dataset of deployment.catalog.navigationDatasets)bindings.set('navigation:'+dataset.datasetId,
    {archiveUrl:dataset.bundle.url,archiveSha256:dataset.bundle.sha256,archiveByteSize:dataset.bundle.byteSize});
  const current=new Map(deployment.artifacts.map(a=>[a.sourceId,a]));
  if(current.size!==deployment.artifacts.length||bindings.size!==current.size||new Set(deployment.artifacts.map(a=>a.artifactId)).size!==current.size||
    new Set(deployment.artifacts.map(a=>a.fileName)).size!==current.size)issue('Artifact inventory must exactly match hosted bindings');
  for(const [id,binding] of bindings){const artifact=current.get(id);
    if(!artifact||artifact.sha256!==binding.archiveSha256||artifact.byteSize!==binding.archiveByteSize||artifact.byteSize>64*1024**3||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}\.(pmtiles|nav)$/u.test(artifact.fileName)||
      binding.archiveUrl!==`${deployment.publicMapOrigin}/maps/${artifact.fileName}`||
      artifact.acquisitionUrl!==`${deployment.publicMapOrigin}/acquisition/${artifact.fileName}`)issue('Unbound outdoor or navigation artifact: '+id);
  }
  const retained=new Map([...deployment.artifacts,...deployment.retiredArtifacts].map(a=>[a.artifactId,a]));
  if(retained.size!==deployment.artifacts.length+deployment.retiredArtifacts.length||deployment.retiredArtifacts.some(a=>
    !/[.](pbf|pmtiles|nav)$/u.test(a.fileName)||a.acquisitionUrl!==`${deployment.publicMapOrigin}/acquisition/${a.fileName}`))issue('Retirement evidence must remain distinct');
  for(const [list,available] of [[deployment.changedArtifactIds,new Set(retained.keys())],
    [deployment.changedCatalogIds,new Set([...bindings.keys(),...deployment.catalog.sources.map(s=>s.sourceId)])]] as const)
    if(new Set(list).size!==list.length||list.some(id=>!available.has(id)))issue('Changed IDs must be unique bound artifacts or sources');
  for(const derivation of deployment.nationalDerivations)for(const output of derivation.outputs)
    if(retained.get(output.artifactId)?.sha256!==output.sha256)issue('Derivation output differs from retained evidence');
  for(const dataset of deployment.catalog.navigationDatasets)
    if(!deployment.nationalDerivations.some(d=>d.kind==='VALHALLA_NAVIGATION'&&canonicalJson(d.receipt.dataset??null)===canonicalJson(dataset)&&
      d.outputs.some(output=>output.artifactId===current.get('navigation:'+dataset.datasetId)?.artifactId&&output.sha256===dataset.bundle.sha256)))
      issue('Navigation catalog differs from its complete graph build receipt');
  for(const source of deployment.catalog.sources.filter(s=>'outdoorContract' in s)){
    if(!deployment.nationalDerivations.some(d=>d.kind==='OUTDOOR_DISPLAY'&&
      (d.receipt.archive as {sha256?:unknown}|undefined)?.sha256===source.archiveSha256&&
      (d.receipt.source as {snapshotAt?:unknown}|undefined)?.snapshotAt===source.osmTimestamp))
      issue('Outdoor display catalog differs from its build receipt');
  }
  if(deployment.previousCatalogVersion===deployment.catalog.catalogVersion)issue('Publication needs a new catalog revision');
});
export type RockdevGeospatialDeploymentV6=z.infer<typeof RockdevGeospatialDeploymentV6Schema>;

export const RockdevGeospatialDeploymentV7Schema=RockdevGeospatialDeploymentV6Schema.innerType().extend({
  schemaVersion:z.literal(7),contract:z.literal('topomare.rockdev.geospatial-deployment.v7'),catalog:RockdevMapCatalogV6Schema,
  retiredArtifacts:RockdevGeospatialDeploymentV5Schema.innerType().shape.retiredArtifacts.min(0),
  nationalDerivations:z.array(z.object({kind:z.enum(['NATIONAL_DSM','NATIONAL_TRAILS','NATIONAL_IMAGERY',
    'MAINLAND_TOPOGRAPHIC_DISPLAY','OUTDOOR_DISPLAY','VALHALLA_NAVIGATION','AUTHORITY_ROUTES']),receiptSha256:Sha256Schema,
    receipt:z.record(z.unknown()),outputs:z.array(z.object({artifactId:NonEmptyIdentifierSchema,sha256:Sha256Schema}).strict()).min(1).max(8192),
  }).strict()).min(1).max(100),
}).strict().superRefine((deployment,context)=>{
  const issue=(message:string)=>context.addIssue({code:'custom',message});
  const bindings=new Map<string,{archiveUrl:string;archiveSha256:string;archiveByteSize:number}>();
  for(const source of deployment.catalog.sources)if('archiveUrl' in source)bindings.set(source.sourceId,source);
  for(const source of deployment.catalog.sources)if(source.role==='AUTHORITY_ROUTES'){const e=source.authorityRouteSnapshot.evidence;
    bindings.set(source.sourceId+':evidence',{archiveUrl:e.url,archiveSha256:e.sha256,archiveByteSize:e.byteSize});}
  for(const coverage of deployment.catalog.coverage)for(const [i,archive] of coverage.hosted.entries()){
    if([...bindings.values()].some(b=>b.archiveUrl===archive.archiveUrl&&b.archiveSha256===archive.archiveSha256&&b.archiveByteSize===archive.archiveByteSize))continue;
    const id=i===0?coverage.sourceId:`${coverage.sourceId}-${i}`;
    if(bindings.has(id))issue('Conflicting hosted coverage identity');bindings.set(id,archive);
  }
  for(const dataset of deployment.catalog.navigationDatasets)bindings.set('navigation:'+dataset.datasetId,
    {archiveUrl:dataset.bundle.url,archiveSha256:dataset.bundle.sha256,archiveByteSize:dataset.bundle.byteSize});
  const current=new Map(deployment.artifacts.map(a=>[a.sourceId,a]));
  if(current.size!==deployment.artifacts.length||bindings.size!==current.size||new Set(deployment.artifacts.map(a=>a.artifactId)).size!==current.size||
    new Set(deployment.artifacts.map(a=>a.fileName)).size!==current.size)issue('Artifact inventory must exactly match hosted bindings');
  for(const [id,binding] of bindings){const artifact=current.get(id);
    if(!artifact||artifact.sha256!==binding.archiveSha256||artifact.byteSize!==binding.archiveByteSize||artifact.byteSize>64*1024**3||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}\.(pmtiles|nav|zip)$/u.test(artifact.fileName)||
      binding.archiveUrl!==`${deployment.publicMapOrigin}/maps/${artifact.fileName}`||
      artifact.acquisitionUrl!==`${deployment.publicMapOrigin}/acquisition/${artifact.fileName}`)issue('Unbound outdoor or navigation artifact: '+id);
  }
  const retained=new Map([...deployment.artifacts,...deployment.retiredArtifacts].map(a=>[a.artifactId,a]));
  if(retained.size!==deployment.artifacts.length+deployment.retiredArtifacts.length||deployment.retiredArtifacts.some(a=>
    !/[.](pbf|pmtiles|nav|zip)$/u.test(a.fileName)||a.acquisitionUrl!==`${deployment.publicMapOrigin}/acquisition/${a.fileName}`))issue('Retirement evidence must remain distinct');
  for(const [list,available] of [[deployment.changedArtifactIds,new Set(retained.keys())],
    [deployment.changedCatalogIds,new Set([...bindings.keys(),...deployment.catalog.sources.map(s=>s.sourceId)])]] as const)
    if(new Set(list).size!==list.length||list.some(id=>!available.has(id)))issue('Changed IDs must be unique bound artifacts or sources');
  for(const derivation of deployment.nationalDerivations)for(const output of derivation.outputs)
    if(retained.get(output.artifactId)?.sha256!==output.sha256)issue('Derivation output differs from retained evidence');
  for(const dataset of deployment.catalog.navigationDatasets)
    if(!deployment.nationalDerivations.some(d=>d.kind==='VALHALLA_NAVIGATION'&&canonicalJson(d.receipt.dataset??null)===canonicalJson(dataset)&&
      d.outputs.some(output=>output.artifactId===current.get('navigation:'+dataset.datasetId)?.artifactId&&output.sha256===dataset.bundle.sha256)))
      issue('Navigation catalog differs from its complete graph build receipt');
  for(const source of deployment.catalog.sources.filter(s=>'outdoorContract' in s)){
    if(!deployment.nationalDerivations.some(d=>d.kind==='OUTDOOR_DISPLAY'&&
      (d.receipt.archive as {sha256?:unknown}|undefined)?.sha256===source.archiveSha256&&
      (d.receipt.source as {snapshotAt?:unknown}|undefined)?.snapshotAt===source.osmTimestamp))
      issue('Outdoor display catalog differs from its build receipt');
  }
  for(const source of deployment.catalog.sources)if(source.role==='AUTHORITY_ROUTES'&&!deployment.nationalDerivations.some(d=>d.kind==='AUTHORITY_ROUTES'&&
    canonicalJson(d.receipt.snapshot??null)===canonicalJson(source.authorityRouteSnapshot)&&d.outputs.some(o=>o.artifactId===current.get(source.sourceId)?.artifactId&&o.sha256===source.archiveSha256)&&
    d.outputs.some(o=>o.artifactId===current.get(source.sourceId+':evidence')?.artifactId&&o.sha256===source.authorityRouteSnapshot.evidence.sha256)))
    issue('Authority routes differ from their complete import receipt');
  if(deployment.previousCatalogVersion===deployment.catalog.catalogVersion)issue('Publication needs a new catalog revision');
});
export type RockdevGeospatialDeploymentV7=z.infer<typeof RockdevGeospatialDeploymentV7Schema>;

export const RockdevMapCatalogSchema = z.union([
  RockdevMapCatalogV6Schema,
  RockdevMapCatalogV5Schema,
  RockdevMapCatalogV4Schema,
  RockdevMapCatalogV3Schema,
  RockdevMapCatalogV2Schema,
  RockdevMapCatalogV1Schema,
]);
export type RockdevMapCatalog = z.infer<typeof RockdevMapCatalogSchema>;
export type RockdevMapSource = RockdevMapSourceV1 | RockdevMapSourceV2 | RockdevMapSourceV3 | RockdevMapSourceV4 | OutdoorVectorSourceV1 | AuthorityRouteSource;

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
