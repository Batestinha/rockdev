import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { mkdtemp, open, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  IsoDateTimeSchema,
  NonEmptyIdentifierSchema,
  Sha256Schema,
  UuidSchema,
} from "@topomare/rockdev-contracts";
import { z } from "zod";

const AbsolutePathSchema = z.string().min(1).refine(
  (path) => isAbsolute(path) && resolve(path) === path,
  "path must be absolute and normalized",
);

const ReviewedFileBindingSchema = z.object({
  path: AbsolutePathSchema,
  byteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  sha256: Sha256Schema,
}).strict();

export const RockdevGeospatialBuildManifestV1Schema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal("topomare.rockdev.geospatial-build.v1"),
  sourceReleaseId: UuidSchema,
  regionId: NonEmptyIdentifierSchema,
  provider: z.string().trim().min(1).max(120),
  dataset: z.string().trim().min(1).max(240),
  mapCatalogVersion: NonEmptyIdentifierSchema,
  observedAt: IsoDateTimeSchema,
  lidarHorizontalCrs: z.literal("EPSG:3763"),
  lidarBounds: z.tuple([
    z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite(),
  ]).refine((bounds) => bounds[0] < bounds[2] && bounds[1] < bounds[3]).optional(),
  aoiGeoJsonFile: AbsolutePathSchema,
  lidarFiles: z.array(AbsolutePathSchema).min(1).max(2_000).optional(),
  lidarDtmGeoTiffFiles: z.array(AbsolutePathSchema).min(1).max(2_000).optional(),
  satelliteGeoTiffFile: AbsolutePathSchema.optional(),
  tools: z.object({
    pdal: AbsolutePathSchema,
    gdalwarp: AbsolutePathSchema,
    gdaldem: AbsolutePathSchema,
    gdalContour: AbsolutePathSchema,
    gdalTranslate: AbsolutePathSchema,
    gdalAddo: AbsolutePathSchema,
    ogr2ogr: AbsolutePathSchema,
    rio: AbsolutePathSchema,
    tippecanoe: AbsolutePathSchema,
    pmtiles: AbsolutePathSchema,
  }).strict(),
}).strict().superRefine((manifest, context) => {
  if (Number(Boolean(manifest.lidarFiles)) + Number(Boolean(manifest.lidarDtmGeoTiffFiles)) !== 1) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["lidarFiles"],
      message: "provide exactly one LiDAR point-cloud or DTM GeoTIFF input set",
    });
  }
  if (manifest.lidarFiles && !manifest.lidarBounds) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["lidarBounds"],
      message: "point-cloud processing requires explicit EPSG:3763 bounds",
    });
  }
});

export const RockdevGeospatialBuildManifestV2Schema = z.object({
  schemaVersion: z.literal(2),
  contract: z.literal("topomare.rockdev.geospatial-build.v2"),
  sourceReleaseId: UuidSchema,
  regionId: z.literal("arrabida"),
  provider: z.string().trim().min(1).max(120),
  dataset: z.string().trim().min(1).max(240),
  mapCatalogVersion: NonEmptyIdentifierSchema,
  observedAt: IsoDateTimeSchema,
  aoi: z.object({
    park: AbsolutePathSchema,
    land: AbsolutePathSchema,
    acquisition: AbsolutePathSchema,
    terrainSupport: AbsolutePathSchema,
    positiveTerrain: AbsolutePathSchema,
  }).strict(),
  imagery: z.object({
    geoTiffFiles: z.array(AbsolutePathSchema).min(1).max(2_000),
    minimumZoom: z.literal(14),
    maximumZoom: z.literal(19),
    format: z.literal("WEBP"),
    quality: z.literal(95),
  }).strict(),
  terrain: z.object({
    baseDtmGeoTiffFile: AbsolutePathSchema,
    lidarDtmGeoTiffFiles: z.array(AbsolutePathSchema).min(1).max(2_000),
    baseNoDataValue: z.number().finite().max(0),
    lidarNoDataValue: z.number().finite().max(0),
    horizontalCrs: z.literal("EPSG:3763"),
    verticalDatum: z.literal("CASCAIS_HEIGHT"),
    baseResolutionMetres: z.literal(10),
    detailResolutionMetres: z.literal(0.5),
    contourIntervalMetres: z.literal(2),
    landThresholdMetres: z.literal(0.05),
    allowedElevationMetres: z.tuple([z.literal(-100), z.literal(1000)]),
  }).strict(),
  trails: z.object({
    portugalOsmPbf: AbsolutePathSchema,
    sourceSnapshot: IsoDateTimeSchema,
    graphVersion: NonEmptyIdentifierSchema,
  }).strict(),
  sourceEvidence: z.object({
    sourceReview: ReviewedFileBindingSchema,
    cddReceipt: ReviewedFileBindingSchema,
    regionalDemArchive: ReviewedFileBindingSchema,
    regionalDemTiff: ReviewedFileBindingSchema,
    osmPbf: ReviewedFileBindingSchema,
    aoi: z.object({
      park: ReviewedFileBindingSchema,
      land: ReviewedFileBindingSchema,
      acquisition: ReviewedFileBindingSchema,
      terrainSupport: ReviewedFileBindingSchema,
      positiveTerrain: ReviewedFileBindingSchema,
    }).strict(),
  }).strict(),
  release: z.object({
    artifacts: z.object({
      imagery: z.literal("arrabida-ortofotos-2025-v1.pmtiles"),
      trails: z.literal("arrabida-trails-v1.pmtiles"),
      routing: z.literal("arrabida-trail-routing-v1.pbf"),
      baseDem: z.literal("arrabida-base-dem-v1.pmtiles"),
      detailDem: z.literal("arrabida-lidar-dem-v2.pmtiles"),
      slope: z.literal("arrabida-lidar-slope-v2.pmtiles"),
      contours: z.literal("arrabida-lidar-contours-v2.pmtiles"),
      detectorCog: z.literal("arrabida-lidar-analysis-v2.cog.tif"),
      accessWays: z.literal("arrabida-access-ways-v1.geojson").optional(),
    }).strict(),
    zooms: z.object({
      imagery: z.tuple([z.literal(14), z.literal(19)]),
      trails: z.tuple([z.literal(12), z.literal(19)]),
      baseDem: z.tuple([z.literal(8), z.literal(14)]),
      detailDem: z.tuple([z.literal(14), z.literal(18)]),
      terrainSwitch: z.literal(15),
      slope: z.tuple([z.literal(11), z.literal(18)]),
      contours: z.tuple([z.literal(10), z.literal(18)]),
    }).strict(),
  }).strict(),
  tools: z.object({
    gdalwarp: AbsolutePathSchema,
    gdaldem: AbsolutePathSchema,
    gdalContour: AbsolutePathSchema,
    gdalTranslate: AbsolutePathSchema,
    gdalAddo: AbsolutePathSchema,
    gdalBuildVrt: AbsolutePathSchema,
    gdalInfo: AbsolutePathSchema,
    gdalLocationInfo: AbsolutePathSchema,
    ogr2ogr: AbsolutePathSchema,
    rio: AbsolutePathSchema,
    tippecanoe: AbsolutePathSchema,
    pmtiles: AbsolutePathSchema,
    osmium: AbsolutePathSchema,
    tsx: AbsolutePathSchema,
    trailBuilder: AbsolutePathSchema,
    contourBuilder: AbsolutePathSchema,
    demTiler: AbsolutePathSchema,
    demValidator: AbsolutePathSchema,
    imageryValidator: AbsolutePathSchema,
  }).strict(),
}).strict();

export const RockdevGeospatialBuildManifestSchema = z.union([
  RockdevGeospatialBuildManifestV2Schema,
  RockdevGeospatialBuildManifestV1Schema,
]);
export type RockdevGeospatialBuildManifest = z.infer<
  typeof RockdevGeospatialBuildManifestSchema
>;

const DgtCddBandSchema = z.object({
  index: z.number().int().min(1).max(5),
  dataType: z.enum(["Byte", "Float32"]),
  colorInterpretation: z.enum(["Gray", "Red", "Green", "Blue", "NIR", "Alpha"]),
  noDataValue: z.number().finite().optional(),
}).strict();

export const DgtCddReceiptSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal("topomare.rockdev.dgt-cdd-acquisition.v1"),
  provider: z.literal("Direção-Geral do Território"),
  acquiredAt: IsoDateTimeSchema,
  tool: z.object({
    repository: z.literal("https://github.com/qgispt/dgtcd_downer"),
    commit: z.literal("b6c0b349312b66baae66d6772c8e7be5303c2504"),
    archiveSha256: z.literal("7c56c68809e749e2a70c38a11727a5c81a0271a4b58cdb894518c71cba483bd2"),
  }).strict(),
  request: z.object({
    aoiFileName: z.literal("arrabida-acquisition-250m.geojson"),
    aoiSha256: Sha256Schema,
    bboxWgs84: z.tuple([
      z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite(),
    ]),
    queryChunkCount: z.number().int().positive().max(10_000),
    maximumChunkSquareKilometres: z.literal(180),
    requestDelaySeconds: z.literal(5),
    collections: z.tuple([z.literal("MDT-50cm"), z.literal("ORTOS-2025")]),
  }).strict(),
  counts: z.object({
    "MDT-50cm": z.number().int().positive().max(2_000),
    "ORTOS-2025": z.number().int().positive().max(2_000),
  }).strict(),
  files: z.array(z.object({
    collection: z.enum(["MDT-50cm", "ORTOS-2025"]),
    itemId: z.string().trim().min(1).max(240),
    fileName: z.string().trim().min(1).max(240).regex(/^[^/\\]+\.tif$/u),
    byteSize: z.number().int().positive().max(64 * 1_073_741_824),
    sha256: Sha256Schema,
    mediaType: z.string().trim().min(1).max(160),
    sourceUrl: z.string().url().max(2_048),
    dimensions: z.object({
      width: z.number().int().positive().max(100_000),
      height: z.number().int().positive().max(100_000),
    }).strict(),
    crs: z.literal("EPSG:3763"),
    bands: z.array(DgtCddBandSchema).min(1).max(5),
    etag: z.string().trim().min(1).max(200).optional(),
  }).strict()).min(2).max(4_000),
}).strict().superRefine((receipt, context) => {
  for (const collection of ["MDT-50cm", "ORTOS-2025"] as const) {
    const actual = receipt.files.filter((file) => file.collection === collection).length;
    if (actual !== receipt.counts[collection]) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["counts", collection],
        message: `${collection} count does not match the receipt inventory`,
      });
    }
  }
  const identities = new Set(receipt.files.map((file) => `${file.collection}/${file.fileName}`));
  if (identities.size !== receipt.files.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["files"],
      message: "CDD receipt contains a duplicate collection/file identity",
    });
  }
});

export interface GeospatialCommand {
  command: string;
  arguments: string[];
}

function legacyGeospatialCommandPlan(
  manifest: z.infer<typeof RockdevGeospatialBuildManifestV1Schema>,
  outputRoot: string,
  workingRoot: string,
): { pdalPipeline?: object; commands: GeospatialCommand[]; artifacts: string[] } {
  const dtmSource = join(workingRoot, "dtm-epsg3763.tif");
  const dtmWeb = join(workingRoot, "dtm-epsg3857.tif");
  const slopeSource = join(workingRoot, "slope-epsg3763.tif");
  const slope = join(workingRoot, "slope.tif");
  const contourSource = join(workingRoot, "contours-epsg3763-2m.tif");
  const satellite = join(workingRoot, "satellite-epsg3857.tif");
  const contoursGpkg = join(workingRoot, "contours.gpkg");
  const contoursJson = join(workingRoot, "contours.geojsonseq");
  const demMbtiles = join(workingRoot, "dem.mbtiles");
  const slopeMbtiles = join(workingRoot, "slope.mbtiles");
  const satelliteMbtiles = join(workingRoot, "satellite.mbtiles");
  const contoursMbtiles = join(workingRoot, "contours.mbtiles");
  const outputs: Record<string, string> = {
    dem: join(outputRoot, `${manifest.regionId}-lidar-dem.pmtiles`),
    slope: join(outputRoot, `${manifest.regionId}-lidar-slope.pmtiles`),
    contours: join(outputRoot, `${manifest.regionId}-lidar-contours.pmtiles`),
    ...(manifest.satelliteGeoTiffFile ? {
      satellite: join(outputRoot, `${manifest.regionId}-satellite.pmtiles`),
    } : {}),
  };
  const readers = (manifest.lidarFiles ?? []).map((filename, index) => ({
    type: "readers.las", filename, tag: `reader_${index}`,
  }));
  const bounds = manifest.lidarBounds
    ? `([${manifest.lidarBounds[0]},${manifest.lidarBounds[2]}],` +
      `[${manifest.lidarBounds[1]},${manifest.lidarBounds[3]}])`
    : undefined;
  const pdalPipeline = readers.length > 0 ? {
    pipeline: [
      ...readers,
      ...(readers.length > 1 ? [{
        type: "filters.merge", inputs: readers.map((reader) => reader.tag),
      }] : []),
      { type: "filters.crop", bounds: bounds! },
      { type: "filters.smrf", scalar: 1.25, slope: 0.15, threshold: 0.5, window: 18 },
      { type: "filters.range", limits: "Classification[2:2]" },
      {
        type: "writers.gdal", filename: dtmSource, resolution: 1,
        output_type: "min", data_type: "float32", nodata: -9999,
        gdaldriver: "GTiff", override_srs: manifest.lidarHorizontalCrs,
      },
    ],
  } : undefined;
  const prepareDtm: GeospatialCommand[] = pdalPipeline ? [
    { command: manifest.tools.pdal, arguments: ["pipeline", join(workingRoot, "pdal.json")] },
  ] : [{
    command: manifest.tools.gdalwarp,
    arguments: [
      "-overwrite", "-s_srs", manifest.lidarHorizontalCrs,
      "-t_srs", manifest.lidarHorizontalCrs, "-r", "bilinear",
      "-cutline", manifest.aoiGeoJsonFile, "-crop_to_cutline", "-dstnodata", "-9999",
      ...manifest.lidarDtmGeoTiffFiles!, dtmSource,
    ],
  }];
  const satelliteCommands: GeospatialCommand[] = manifest.satelliteGeoTiffFile ? [
    { command: manifest.tools.gdalwarp, arguments: [
      "-overwrite", "-t_srs", "EPSG:3857", "-r", "cubic",
      "-cutline", manifest.aoiGeoJsonFile, "-crop_to_cutline",
      manifest.satelliteGeoTiffFile, satellite,
    ] },
    { command: manifest.tools.gdalTranslate, arguments: [
      "-of", "MBTILES", "-co", "TILE_FORMAT=JPEG",
      "-co", "ZOOM_LEVEL_STRATEGY=UPPER", satellite, satelliteMbtiles,
    ] },
    { command: manifest.tools.gdalAddo, arguments: [
      "-r", "average", satelliteMbtiles,
      "2", "4", "8", "16", "32", "64", "128", "256", "512", "1024", "2048",
    ] },
    { command: manifest.tools.pmtiles, arguments: ["convert", satelliteMbtiles, outputs.satellite!] },
  ] : [];
  const commands: GeospatialCommand[] = [
    ...prepareDtm,
    { command: manifest.tools.gdalwarp, arguments: [
      "-overwrite", "-t_srs", "EPSG:3857", "-r", "bilinear",
      "-cutline", manifest.aoiGeoJsonFile, "-crop_to_cutline", "-dstnodata", "-9999",
      dtmSource, dtmWeb,
    ] },
    { command: manifest.tools.gdaldem, arguments: [
      "slope", dtmSource, slopeSource, "-compute_edges", "-alg", "Horn",
    ] },
    { command: manifest.tools.gdalwarp, arguments: [
      "-overwrite", "-t_srs", "EPSG:3857", "-r", "bilinear",
      "-cutline", manifest.aoiGeoJsonFile, "-crop_to_cutline", "-dstnodata", "-9999",
      slopeSource, slope,
    ] },
    { command: manifest.tools.gdalwarp, arguments: [
      "-overwrite", "-s_srs", manifest.lidarHorizontalCrs,
      "-t_srs", manifest.lidarHorizontalCrs, "-tr", "2", "2", "-tap",
      "-r", "bilinear", "-dstnodata", "-9999", dtmSource, contourSource,
    ] },
    { command: manifest.tools.gdalContour, arguments: [
      "-i", "2", "-a", "elevation", "-f", "GPKG", contourSource, contoursGpkg,
    ] },
    { command: manifest.tools.rio, arguments: [
      "rgbify", "-b", "-32768", "-i", "0.00390625",
      "--workers", "1", "--min-z", "8", "--max-z", "18", "--format", "png",
      dtmWeb, demMbtiles,
    ] },
    { command: manifest.tools.gdalTranslate, arguments: [
      "-of", "MBTILES", "-co", "TILE_FORMAT=PNG",
      "-co", "ZOOM_LEVEL_STRATEGY=UPPER", slope, slopeMbtiles,
    ] },
    { command: manifest.tools.gdalAddo, arguments: [
      "-r", "average", slopeMbtiles,
      "2", "4", "8", "16", "32", "64", "128", "256", "512", "1024",
    ] },
    { command: manifest.tools.ogr2ogr, arguments: [
      "-t_srs", "EPSG:4326", "-f", "GeoJSONSeq", contoursJson, contoursGpkg,
    ] },
    { command: manifest.tools.tippecanoe, arguments: [
      "--force", "--layer=contours", "--maximum-zoom=16", "--minimum-zoom=10",
      "--output", contoursMbtiles, contoursJson,
    ] },
    { command: manifest.tools.pmtiles, arguments: ["convert", demMbtiles, outputs.dem!] },
    { command: manifest.tools.pmtiles, arguments: ["convert", slopeMbtiles, outputs.slope!] },
    { command: manifest.tools.pmtiles, arguments: ["convert", contoursMbtiles, outputs.contours!] },
    ...satelliteCommands,
  ];
  return pdalPipeline
    ? { pdalPipeline, commands, artifacts: Object.values(outputs) }
    : { commands, artifacts: Object.values(outputs) };
}

function arrabidaV2CommandPlan(
  manifest: z.infer<typeof RockdevGeospatialBuildManifestV2Schema>,
  outputRoot: string,
  workingRoot: string,
): { commands: GeospatialCommand[]; artifacts: string[]; privateArtifacts: string[] } {
  const imageryVrt = join(workingRoot, "ortofotos-2025.vrt");
  const imageryWeb = join(workingRoot, "ortofotos-2025-epsg3857.tif");
  const imageryMbtiles = join(workingRoot, "ortofotos-2025.mbtiles");
  const dtmVrt = join(workingRoot, "lidar-dtm-05m.vrt");
  const baseSource = join(workingRoot, "terrain-base-10m-epsg3763.tif");
  const lidarDetailSource = join(workingRoot, "lidar-detail-05m-epsg3763.tif");
  const lidarDetailZeroMaskedVrt = join(workingRoot, "lidar-detail-zero-masked.vrt");
  const baseWeb = join(workingRoot, "terrain-base-10m-epsg3857.tif");
  const detailCompositeVrt = join(workingRoot, "terrain-detail-composite.vrt");
  const detailWeb = join(workingRoot, "terrain-detail-epsg3857.tif");
  const slopeSource = join(workingRoot, "lidar-slope-epsg3763.tif");
  const slopeWeb = join(workingRoot, "lidar-slope-epsg3857.tif");
  const contoursRawJson = join(workingRoot, "lidar-contours-2m.bounded.raw.geojsonseq");
  const contoursJson = join(workingRoot, "lidar-contours-2m.geojsonseq");
  const baseMbtiles = join(workingRoot, "terrain-base.mbtiles");
  const detailMbtiles = join(workingRoot, "terrain-detail.mbtiles");
  const slopeMbtiles = join(workingRoot, "lidar-slope.mbtiles");
  const contoursMbtiles = join(workingRoot, "lidar-contours.mbtiles");
  const osmSpatialWays = join(workingRoot, "arrabida-spatial-ways.osm.pbf");
  const osmNodeIndex = join(workingRoot, "arrabida-osm-node-locations.idx");
  const osmJson = join(workingRoot, "arrabida-spatial-lines.geojsonseq");
  const trailsJson = join(workingRoot, "trails.geojsonseq");
  const junctionsJson = join(workingRoot, "trail-junctions.geojsonseq");
  const accessWaysWgs84 = join(workingRoot, "access-ways-wgs84.geojsonseq");
  const trailsMbtiles = join(workingRoot, "trails.mbtiles");
  const outputs = {
    imagery: join(outputRoot, manifest.release.artifacts.imagery),
    trails: join(outputRoot, manifest.release.artifacts.trails),
    routing: join(outputRoot, manifest.release.artifacts.routing),
    baseDem: join(outputRoot, manifest.release.artifacts.baseDem),
    detailDem: join(outputRoot, manifest.release.artifacts.detailDem),
    slope: join(outputRoot, manifest.release.artifacts.slope),
    contours: join(outputRoot, manifest.release.artifacts.contours),
  };
  const detectorCog = join(outputRoot, manifest.release.artifacts.detectorCog);
  const accessWays = join(
    outputRoot,
    manifest.release.artifacts.accessWays ?? "arrabida-access-ways-v1.geojson",
  );
  // Keep the shared host responsive while allowing GDAL to use the two CPUs
  // assigned to the immutable geospatial build container. `-multi` separates
  // input/output work from the warp kernel; NUM_THREADS bounds kernel work.
  const boundedWarpConcurrency = ["-multi", "-wo", "NUM_THREADS=2", "-wm", "256"];
  // The 25 cm imagery and full-park 0.5 m rasters can exceed classic TIFF's
  // 4 GiB offset limit. BigTIFF must be selected when each file is created;
  // GDAL cannot safely promote an already-started classic TIFF in place.
  const largeGeoTiffCreationOptions = [
    "-co", "TILED=YES", "-co", "COMPRESS=DEFLATE",
    "-co", "BIGTIFF=YES", "-co", "NUM_THREADS=2",
  ];
  const overviewFactors = (zooms: readonly [number, number]) =>
    Array.from({ length: zooms[1] - zooms[0] }, (_unused, index) => String(2 ** (index + 1)));
  const commands: GeospatialCommand[] = [
    { command: manifest.tools.gdalBuildVrt, arguments: [imageryVrt, ...manifest.imagery.geoTiffFiles] },
    { command: manifest.tools.gdalInfo, arguments: ["-json", imageryVrt] },
    { command: manifest.tools.gdalwarp, arguments: [
      "-overwrite", ...boundedWarpConcurrency,
      "-t_srs", "EPSG:3857", "-r", "lanczos", "-srcnodata", "0",
      "-dstnodata", "0", "-tr", "0.29858214173896974", "0.29858214173896974", "-tap",
      "-cutline", manifest.aoi.acquisition, "-crop_to_cutline",
      ...largeGeoTiffCreationOptions,
      imageryVrt, imageryWeb,
    ] },
    { command: manifest.tools.gdalTranslate, arguments: [
      "-of", "MBTILES", "-b", "1", "-b", "2", "-b", "3",
      "-co", "TILE_FORMAT=WEBP", "-co", "QUALITY=95", "-co", "BLOCKSIZE=256",
      "-co", "ZOOM_LEVEL_STRATEGY=LOWER", imageryWeb, imageryMbtiles,
    ] },
    { command: manifest.tools.gdalAddo, arguments: [
      "-r", "average", imageryMbtiles, ...overviewFactors(manifest.release.zooms.imagery),
    ] },
    { command: manifest.tools.pmtiles, arguments: ["convert", imageryMbtiles, outputs.imagery] },
    { command: manifest.tools.tsx, arguments: [
      manifest.tools.imageryValidator, "--source", imageryWeb, "--archive", outputs.imagery,
      "--gdal-translate", manifest.tools.gdalTranslate,
      "--samples", "50", "--mean-ssim", "0.99", "--minimum-ssim", "0.98",
    ] },

    { command: manifest.tools.gdalBuildVrt, arguments: [
      "-srcnodata", String(manifest.terrain.lidarNoDataValue),
      "-vrtnodata", String(manifest.terrain.lidarNoDataValue), dtmVrt,
      ...manifest.terrain.lidarDtmGeoTiffFiles,
    ] },
    { command: manifest.tools.gdalInfo, arguments: ["-json", "-stats", dtmVrt] },
    { command: manifest.tools.gdalwarp, arguments: [
      "-overwrite", ...boundedWarpConcurrency,
      "-s_srs", "EPSG:3763", "-t_srs", "EPSG:3763",
      "-te_srs", "EPSG:4326", "-te", "-9.84375", "37.7185903", "-8.4375", "38.8225910",
      "-tr", "10", "10", "-tap", "-r", "average",
      "-srcnodata", String(manifest.terrain.baseNoDataValue), "-dstnodata", "0",
      ...largeGeoTiffCreationOptions,
      manifest.terrain.baseDtmGeoTiffFile, baseSource,
    ] },
    { command: manifest.tools.gdalwarp, arguments: [
      "-overwrite", ...boundedWarpConcurrency,
      "-s_srs", "EPSG:3763", "-t_srs", "EPSG:3763",
      // The provider uses exact zero for water/no-return patches in otherwise
      // valid LiDAR sheets. This crop is already aligned to the native 0.5 m
      // grid, so nearest-neighbour preserves those exact zeros for the VRT
      // overlay below to treat as NoData and fill from the regional DEM.
      // Bilinear resampling can turn zero into a positive Float32 subnormal,
      // defeating the fallback and later encoding a false 0 m terrain pit.
      "-tr", "0.5", "0.5", "-tap", "-r", "near",
      "-srcnodata", String(manifest.terrain.lidarNoDataValue),
      "-dstnodata", "0", "-cutline", manifest.aoi.terrainSupport, "-crop_to_cutline",
      ...largeGeoTiffCreationOptions,
      dtmVrt, lidarDetailSource,
    ] },
    { command: manifest.tools.gdalBuildVrt, arguments: [
      // GDAL preserves a valid Float32 zero beside a zero NoData sentinel by
      // nudging it to the smallest positive Float32. Mask that pinned value
      // in an intermediate VRT; its declared zero NoData then also masks the
      // exact zero pixels outside the cutline when the composite reads it.
      "-overwrite", "-srcnodata", "1.401298464324817e-45", "-vrtnodata", "0",
      lidarDetailZeroMaskedVrt, lidarDetailSource,
    ] },
    { command: manifest.tools.gdalwarp, arguments: [
      "-overwrite", ...boundedWarpConcurrency,
      "-t_srs", "EPSG:3857", "-r", "bilinear", "-srcnodata", "0",
      "-dstnodata", "0", ...largeGeoTiffCreationOptions, baseSource, baseWeb,
    ] },
    { command: manifest.tools.gdalBuildVrt, arguments: [
      "-overwrite", "-resolution", "highest", "-srcnodata", "0", "-vrtnodata", "0",
      detailCompositeVrt, baseSource, lidarDetailZeroMaskedVrt,
    ] },
    { command: manifest.tools.gdalwarp, arguments: [
      "-overwrite", ...boundedWarpConcurrency,
      "-t_srs", "EPSG:3857", "-r", "bilinear", "-srcnodata", "0",
      "-dstnodata", "0", "-cutline", manifest.aoi.terrainSupport, "-crop_to_cutline",
      ...largeGeoTiffCreationOptions,
      detailCompositeVrt, detailWeb,
    ] },
    { command: manifest.tools.gdaldem, arguments: [
      "slope", dtmVrt, slopeSource, "-compute_edges", "-alg", "Horn",
      ...largeGeoTiffCreationOptions,
    ] },
    { command: manifest.tools.gdalwarp, arguments: [
      "-overwrite", ...boundedWarpConcurrency,
      "-t_srs", "EPSG:3857", "-r", "bilinear",
      // gdaldem emits Float32 slope NoData as -9999 regardless of the input
      // DTM's provider-specific -999 sentinel.
      "-srcnodata", "-9999",
      "-dstnodata", "0", "-cutline", manifest.aoi.land, "-crop_to_cutline",
      ...largeGeoTiffCreationOptions, slopeSource, slopeWeb,
    ] },
    { command: manifest.tools.tsx, arguments: [
      manifest.tools.contourBuilder,
      "--source", dtmVrt, "--output", contoursRawJson,
      "--gdal-info", manifest.tools.gdalInfo,
      "--gdal-translate", manifest.tools.gdalTranslate,
      "--gdal-contour", manifest.tools.gdalContour,
      "--interval", String(manifest.terrain.contourIntervalMetres),
      "--nodata", String(manifest.terrain.lidarNoDataValue),
      "--chunk-rows", "2048", "--apply",
    ] },
    { command: manifest.tools.ogr2ogr, arguments: [
      "-clipsrc", manifest.aoi.land, "-t_srs", "EPSG:4326", "-f", "GeoJSONSeq",
      contoursJson, contoursRawJson,
    ] },
    { command: manifest.tools.demTiler, arguments: [
      "--source", baseWeb, "--output", baseMbtiles,
      "--minimum-zoom", String(manifest.release.zooms.baseDem[0]),
      "--maximum-zoom", String(manifest.release.zooms.baseDem[1]),
      "--base-value", "-32768", "--interval", "0.00390625",
      "--format", "png", "--workers", "2", "--commit-tiles", "256", "--apply",
    ] },
    { command: manifest.tools.demTiler, arguments: [
      "--source", detailWeb, "--output", detailMbtiles,
      "--minimum-zoom", String(manifest.release.zooms.detailDem[0]),
      "--maximum-zoom", String(manifest.release.zooms.detailDem[1]),
      "--base-value", "-32768", "--interval", "0.00390625",
      "--format", "png", "--workers", "2", "--commit-tiles", "256", "--apply",
    ] },
    { command: manifest.tools.gdalTranslate, arguments: [
      "-of", "MBTILES", "-co", "TILE_FORMAT=PNG", "-co", "BLOCKSIZE=256",
      "-co", "ZOOM_LEVEL_STRATEGY=UPPER", slopeWeb, slopeMbtiles,
    ] },
    { command: manifest.tools.gdalAddo, arguments: [
      "-r", "average", slopeMbtiles, ...overviewFactors(manifest.release.zooms.slope),
    ] },
    { command: manifest.tools.tippecanoe, arguments: [
      "--force", "--layer=contours",
      `--minimum-zoom=${manifest.release.zooms.contours[0]}`,
      `--maximum-zoom=${manifest.release.zooms.contours[1]}`,
      "--output", contoursMbtiles, contoursJson,
    ] },
    { command: manifest.tools.pmtiles, arguments: ["convert", baseMbtiles, outputs.baseDem] },
    { command: manifest.tools.pmtiles, arguments: ["convert", detailMbtiles, outputs.detailDem] },
    { command: manifest.tools.pmtiles, arguments: ["convert", slopeMbtiles, outputs.slope] },
    { command: manifest.tools.pmtiles, arguments: ["convert", contoursMbtiles, outputs.contours] },
    { command: manifest.tools.tsx, arguments: [
      manifest.tools.demValidator, "--archive", outputs.baseDem,
      "--minimum-zoom", String(manifest.release.zooms.baseDem[0]),
      "--maximum-zoom", String(manifest.release.zooms.baseDem[1]),
      "--minimum-elevation", String(manifest.terrain.allowedElevationMetres[0]),
      "--maximum-elevation", String(manifest.terrain.allowedElevationMetres[1]),
      "--nodata-policy", "outside-land-only", "--land-aoi", manifest.aoi.land,
      "--positive-terrain", manifest.aoi.positiveTerrain,
      "--positive-terrain-threshold", String(manifest.terrain.landThresholdMetres),
      "--gdal-location-info", manifest.tools.gdalLocationInfo,
    ] },
    { command: manifest.tools.tsx, arguments: [
      manifest.tools.demValidator, "--archive", outputs.detailDem,
      "--minimum-zoom", String(manifest.release.zooms.detailDem[0]),
      "--maximum-zoom", String(manifest.release.zooms.detailDem[1]),
      "--minimum-elevation", String(manifest.terrain.allowedElevationMetres[0]),
      "--maximum-elevation", String(manifest.terrain.allowedElevationMetres[1]),
      "--nodata-policy", "outside-land-only", "--land-aoi", manifest.aoi.land,
      "--positive-terrain", manifest.aoi.positiveTerrain,
      "--positive-terrain-threshold", String(manifest.terrain.landThresholdMetres),
      "--gdal-location-info", manifest.tools.gdalLocationInfo,
    ] },
    { command: manifest.tools.gdalTranslate, arguments: [
      "-of", "COG", "-co", "COMPRESS=ZSTD", "-co", "BIGTIFF=YES", dtmVrt, detectorCog,
    ] },

    { command: manifest.tools.osmium, arguments: [
      "extract", "--verbose", "--strategy", "complete_ways", "--option", "relations=false",
      "--polygon", manifest.aoi.terrainSupport, "--set-bounds", "--fsync", "--output",
      osmSpatialWays, manifest.trails.portugalOsmPbf,
    ] },
    { command: manifest.tools.osmium, arguments: [
      "export", "--verbose", "--index-type", `sparse_file_array,${osmNodeIndex}`,
      "--geometry-types", "linestring", "--attributes", "id", "--stop-on-error",
      "--output-format", "geojsonseq", "--fsync", "--output", osmJson, osmSpatialWays,
    ] },
    { command: manifest.tools.tsx, arguments: [
      manifest.tools.trailBuilder, "--input", osmJson, "--land-aoi", manifest.aoi.land,
      "--trails", trailsJson, "--junctions", junctionsJson, "--graph", outputs.routing,
      "--access-ways", accessWaysWgs84,
      "--graph-version", manifest.trails.graphVersion,
      "--source-snapshot", manifest.trails.sourceSnapshot,
    ] },
    { command: manifest.tools.ogr2ogr, arguments: [
      "-f", "GeoJSON", "-s_srs", "EPSG:4326", "-t_srs", "EPSG:3763",
      "-lco", "RFC7946=NO", "-nln", "access_ways", accessWays, accessWaysWgs84,
    ] },
    { command: manifest.tools.tippecanoe, arguments: [
      "--force", `--minimum-zoom=${manifest.release.zooms.trails[0]}`,
      `--maximum-zoom=${manifest.release.zooms.trails[1]}`, "--no-feature-limit",
      "--no-tile-size-limit", "--drop-rate=0", "--output", trailsMbtiles,
      `--named-layer=trails:${trailsJson}`,
      `--named-layer=trail_junctions:${junctionsJson}`,
    ] },
    { command: manifest.tools.pmtiles, arguments: ["convert", trailsMbtiles, outputs.trails] },
    ...Object.values(outputs).filter((path) => path.endsWith(".pmtiles")).map((path) => ({
      command: manifest.tools.pmtiles,
      arguments: ["verify", path],
    })),
  ];
  return { commands, artifacts: Object.values(outputs), privateArtifacts: [detectorCog, accessWays] };
}

type V2Manifest = z.infer<typeof RockdevGeospatialBuildManifestV2Schema>;

export function geospatialContoursResumePlan(
  manifest: V2Manifest,
  outputRoot: string,
  workingRoot: string,
): {
  allowedOutputFileNames: string[];
  prerequisitePaths: string[];
  commands: GeospatialCommand[];
} {
  const fullPlan = arrabidaV2CommandPlan(manifest, outputRoot, workingRoot);
  const contourIndex = fullPlan.commands.findIndex((command) =>
    command.command === manifest.tools.tsx &&
    command.arguments.includes(manifest.tools.contourBuilder) &&
    command.arguments.includes(join(workingRoot, "lidar-contours-2m.bounded.raw.geojsonseq"))
  );
  const imageryValidation = fullPlan.commands.find((command) =>
    command.command === manifest.tools.tsx &&
    command.arguments.includes(manifest.tools.imageryValidator)
  );
  if (contourIndex < 0 || !imageryValidation) {
    throw new Error("Arrábida v2 contour recovery boundary is incomplete");
  }
  const prerequisitePaths = [
    join(workingRoot, "ortofotos-2025-epsg3857.tif"),
    join(workingRoot, "lidar-dtm-05m.vrt"),
    join(workingRoot, "terrain-base-10m-epsg3857.tif"),
    join(workingRoot, "terrain-detail-epsg3857.tif"),
    join(workingRoot, "lidar-slope-epsg3857.tif"),
  ];
  return {
    allowedOutputFileNames: [manifest.release.artifacts.imagery],
    prerequisitePaths,
    commands: [
      imageryValidation,
      ...prerequisitePaths.map((path) => ({
        command: manifest.tools.gdalInfo,
        arguments: ["-json", path],
      })),
      ...fullPlan.commands.slice(contourIndex),
    ],
  };
}

export function geospatialTerrainTilesResumePlan(
  manifest: V2Manifest,
  outputRoot: string,
  workingRoot: string,
): {
  allowedOutputFileNames: string[];
  prerequisitePaths: string[];
  commands: GeospatialCommand[];
} {
  const fullPlan = arrabidaV2CommandPlan(manifest, outputRoot, workingRoot);
  const baseTilesIndex = fullPlan.commands.findIndex((command) =>
    command.command === manifest.tools.demTiler &&
    command.arguments.includes(join(workingRoot, "terrain-base.mbtiles"))
  );
  const imageryValidation = fullPlan.commands.find((command) =>
    command.command === manifest.tools.tsx &&
    command.arguments.includes(manifest.tools.imageryValidator)
  );
  if (baseTilesIndex < 0 || !imageryValidation) {
    throw new Error("Arrábida v2 terrain-tile recovery boundary is incomplete");
  }
  const rasterPrerequisites = [
    join(workingRoot, "ortofotos-2025-epsg3857.tif"),
    join(workingRoot, "lidar-dtm-05m.vrt"),
    join(workingRoot, "terrain-base-10m-epsg3857.tif"),
    join(workingRoot, "terrain-detail-epsg3857.tif"),
    join(workingRoot, "lidar-slope-epsg3857.tif"),
  ];
  return {
    allowedOutputFileNames: [manifest.release.artifacts.imagery],
    prerequisitePaths: [
      ...rasterPrerequisites,
      join(workingRoot, "lidar-contours-2m.geojsonseq"),
    ],
    commands: [
      imageryValidation,
      ...rasterPrerequisites.map((path) => ({
        command: manifest.tools.gdalInfo,
        arguments: ["-json", path],
      })),
      ...fullPlan.commands.slice(baseTilesIndex),
    ],
  };
}

export function geospatialDetailTerrainResumePlan(
  manifest: V2Manifest,
  outputRoot: string,
  workingRoot: string,
): {
  allowedOutputFileNames: string[];
  prerequisitePaths: string[];
  commands: GeospatialCommand[];
} {
  const fullPlan = arrabidaV2CommandPlan(manifest, outputRoot, workingRoot);
  const lidarDetailSource = join(workingRoot, "lidar-detail-05m-epsg3763.tif");
  const lidarDetailZeroMaskedVrt = join(workingRoot, "lidar-detail-zero-masked.vrt");
  const detailCompositeVrt = join(workingRoot, "terrain-detail-composite.vrt");
  const detailWeb = join(workingRoot, "terrain-detail-epsg3857.tif");
  const detailMbtiles = join(workingRoot, "terrain-detail.mbtiles");
  const baseMbtiles = join(workingRoot, "terrain-base.mbtiles");
  const detailWarp = fullPlan.commands.find((command) =>
    command.command === manifest.tools.gdalwarp && command.arguments.at(-1) === lidarDetailSource
  );
  const detailComposite = fullPlan.commands.find((command) =>
    command.command === manifest.tools.gdalBuildVrt && command.arguments.includes(detailCompositeVrt)
  );
  const detailZeroMask = fullPlan.commands.find((command) =>
    command.command === manifest.tools.gdalBuildVrt &&
    command.arguments.includes(lidarDetailZeroMaskedVrt)
  );
  const detailWebWarp = fullPlan.commands.find((command) =>
    command.command === manifest.tools.gdalwarp && command.arguments.at(-1) === detailWeb
  );
  const detailTiles = fullPlan.commands.find((command) =>
    command.command === manifest.tools.demTiler && command.arguments.includes(detailMbtiles)
  );
  const conversionIndex = fullPlan.commands.findIndex((command) =>
    command.command === manifest.tools.pmtiles && command.arguments[0] === "convert" &&
    command.arguments[1] === baseMbtiles
  );
  const imageryValidation = fullPlan.commands.find((command) =>
    command.command === manifest.tools.tsx &&
    command.arguments.includes(manifest.tools.imageryValidator)
  );
  if (!detailWarp || !detailZeroMask || !detailComposite || !detailWebWarp || !detailTiles ||
      conversionIndex < 0 || !imageryValidation) {
    throw new Error("Arrábida v2 detail-terrain recovery boundary is incomplete");
  }
  const rasterPrerequisites = [
    join(workingRoot, "ortofotos-2025-epsg3857.tif"),
    join(workingRoot, "lidar-dtm-05m.vrt"),
    join(workingRoot, "terrain-base-10m-epsg3763.tif"),
    join(workingRoot, "terrain-base-10m-epsg3857.tif"),
    join(workingRoot, "lidar-slope-epsg3857.tif"),
  ];
  return {
    allowedOutputFileNames: [manifest.release.artifacts.imagery],
    prerequisitePaths: [
      ...rasterPrerequisites,
      baseMbtiles,
      join(workingRoot, "lidar-slope.mbtiles"),
      join(workingRoot, "lidar-contours.mbtiles"),
    ],
    commands: [
      imageryValidation,
      ...rasterPrerequisites.map((path) => ({
        command: manifest.tools.gdalInfo,
        arguments: ["-json", path],
      })),
      detailWarp,
      detailZeroMask,
      detailComposite,
      detailWebWarp,
      { command: manifest.tools.gdalInfo, arguments: ["-json", detailWeb] },
      detailTiles,
      ...fullPlan.commands.slice(conversionIndex),
    ],
  };
}

export function geospatialDetailTilesResumePlan(
  manifest: V2Manifest,
  outputRoot: string,
  workingRoot: string,
): {
  allowedOutputFileNames: string[];
  prerequisitePaths: string[];
  commands: GeospatialCommand[];
} {
  const fullPlan = arrabidaV2CommandPlan(manifest, outputRoot, workingRoot);
  const detailWeb = join(workingRoot, "terrain-detail-epsg3857.tif");
  const detailMbtiles = join(workingRoot, "terrain-detail.mbtiles");
  const baseMbtiles = join(workingRoot, "terrain-base.mbtiles");
  const detailTiles = fullPlan.commands.find((command) =>
    command.command === manifest.tools.demTiler && command.arguments.includes(detailMbtiles)
  );
  const conversionIndex = fullPlan.commands.findIndex((command) =>
    command.command === manifest.tools.pmtiles && command.arguments[0] === "convert" &&
    command.arguments[1] === baseMbtiles
  );
  const imageryValidation = fullPlan.commands.find((command) =>
    command.command === manifest.tools.tsx &&
    command.arguments.includes(manifest.tools.imageryValidator)
  );
  if (!detailTiles || conversionIndex < 0 || !imageryValidation) {
    throw new Error("Arrábida v2 detail-tile recovery boundary is incomplete");
  }
  const rasterPrerequisites = [
    join(workingRoot, "ortofotos-2025-epsg3857.tif"),
    join(workingRoot, "lidar-dtm-05m.vrt"),
    detailWeb,
  ];
  return {
    allowedOutputFileNames: [manifest.release.artifacts.imagery],
    prerequisitePaths: [
      ...rasterPrerequisites,
      baseMbtiles,
      join(workingRoot, "lidar-slope.mbtiles"),
      join(workingRoot, "lidar-contours.mbtiles"),
    ],
    commands: [
      imageryValidation,
      ...rasterPrerequisites.map((path) => ({
        command: manifest.tools.gdalInfo,
        arguments: ["-json", path],
      })),
      detailTiles,
      ...fullPlan.commands.slice(conversionIndex),
    ],
  };
}

export function geospatialDemValidationResumePlan(
  manifest: V2Manifest,
  outputRoot: string,
  workingRoot: string,
): {
  allowedOutputFileNames: string[];
  prerequisitePaths: string[];
  commands: GeospatialCommand[];
} {
  const fullPlan = arrabidaV2CommandPlan(manifest, outputRoot, workingRoot);
  const baseValidationIndex = fullPlan.commands.findIndex((command) =>
    command.command === manifest.tools.tsx &&
    command.arguments.includes(manifest.tools.demValidator) &&
    command.arguments.includes(join(outputRoot, manifest.release.artifacts.baseDem))
  );
  const imageryValidation = fullPlan.commands.find((command) =>
    command.command === manifest.tools.tsx &&
    command.arguments.includes(manifest.tools.imageryValidator)
  );
  if (baseValidationIndex < 0 || !imageryValidation) {
    throw new Error("Arrábida v2 DEM-validation recovery boundary is incomplete");
  }
  const prerequisitePaths = [
    join(workingRoot, "ortofotos-2025-epsg3857.tif"),
    join(workingRoot, "lidar-dtm-05m.vrt"),
  ];
  return {
    allowedOutputFileNames: [
      manifest.release.artifacts.imagery,
      manifest.release.artifacts.baseDem,
      manifest.release.artifacts.detailDem,
      manifest.release.artifacts.slope,
      manifest.release.artifacts.contours,
    ],
    prerequisitePaths,
    commands: [
      imageryValidation,
      ...prerequisitePaths.map((path) => ({
        command: manifest.tools.gdalInfo,
        arguments: ["-json", path],
      })),
      ...fullPlan.commands.slice(baseValidationIndex),
    ],
  };
}

export function geospatialLandProductsResumePlan(
  manifest: V2Manifest,
  outputRoot: string,
  workingRoot: string,
): {
  allowedOutputFileNames: string[];
  prerequisitePaths: string[];
  commands: GeospatialCommand[];
} {
  const fullPlan = arrabidaV2CommandPlan(manifest, outputRoot, workingRoot);
  const slopeWarpIndex = fullPlan.commands.findIndex((command) =>
    command.command === manifest.tools.gdalwarp &&
    command.arguments.at(-1) === join(workingRoot, "lidar-slope-epsg3857.tif")
  );
  const imageryValidation = fullPlan.commands.find((command) =>
    command.command === manifest.tools.tsx &&
    command.arguments.includes(manifest.tools.imageryValidator)
  );
  if (slopeWarpIndex < 0 || !imageryValidation) {
    throw new Error("Arrábida v2 land-product recovery boundary is incomplete");
  }
  const rasterPrerequisites = [
    join(workingRoot, "ortofotos-2025-epsg3857.tif"),
    join(workingRoot, "lidar-dtm-05m.vrt"),
    join(workingRoot, "lidar-slope-epsg3763.tif"),
  ];
  const prerequisitePaths = [
    ...rasterPrerequisites,
    join(workingRoot, "lidar-contours-2m.bounded.raw.geojsonseq"),
    join(workingRoot, "terrain-base.mbtiles"),
    join(workingRoot, "terrain-detail.mbtiles"),
  ];
  const reusedDemOutputs = new Set([
    join(outputRoot, manifest.release.artifacts.baseDem),
    join(outputRoot, manifest.release.artifacts.detailDem),
  ]);
  return {
    // These artifacts do not depend on the exact terrestrial mask and are
    // copied byte-for-byte into a fresh output directory before recovery.
    allowedOutputFileNames: [
      manifest.release.artifacts.imagery,
      manifest.release.artifacts.baseDem,
      manifest.release.artifacts.detailDem,
    ],
    prerequisitePaths,
    commands: [
      imageryValidation,
      ...rasterPrerequisites.map((path) => ({
        command: manifest.tools.gdalInfo,
        arguments: ["-json", path],
      })),
      ...fullPlan.commands.slice(slopeWarpIndex).filter((command) =>
        !(command.command === manifest.tools.tsx &&
          command.arguments.includes(manifest.tools.contourBuilder)) &&
        command.command !== manifest.tools.demTiler &&
        !(command.command === manifest.tools.pmtiles && command.arguments[0] === "convert" &&
          reusedDemOutputs.has(command.arguments.at(-1)!))
      ),
    ],
  };
}

export function geospatialCommandPlan(
  manifest: RockdevGeospatialBuildManifest,
  outputRoot: string,
  workingRoot: string,
): {
  pdalPipeline?: object;
  commands: GeospatialCommand[];
  artifacts: string[];
  privateArtifacts?: string[];
} {
  return manifest.schemaVersion === 2
    ? arrabidaV2CommandPlan(manifest, outputRoot, workingRoot)
    : legacyGeospatialCommandPlan(manifest, outputRoot, workingRoot);
}

async function readBuildManifest(path: string): Promise<RockdevGeospatialBuildManifest> {
  if (!isAbsolute(path) || resolve(path) !== path) throw new Error("build manifest path is invalid");
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size < 2 || metadata.size > 1_048_576) {
      throw new Error("build manifest is not one bounded regular file");
    }
    return RockdevGeospatialBuildManifestSchema.parse(JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(await handle.readFile()),
    ));
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function regularFile(path: string): Promise<void> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (!(await handle.stat()).isFile()) throw new Error(`${path} is not a regular file`);
  } finally { await handle.close(); }
}

async function run(command: GeospatialCommand): Promise<void> {
  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn(command.command, command.arguments, { stdio: "inherit", shell: false });
    child.once("error", reject);
    child.once("exit", (status, signal) => {
      if (status === 0) resolvePromise();
      else reject(new Error(`${basename(command.command)} failed (${status ?? signal ?? "unknown"})`));
    });
  });
}

async function sha256File(
  path: string,
  maximumBytes = 64 * 1_073_741_824,
): Promise<{ fileName: string; byteSize: number; sha256: string }> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size < 1 || metadata.size > maximumBytes) {
      throw new Error(`${path} is not a bounded artifact`);
    }
    const digest = createHash("sha256");
    for await (const chunk of handle.createReadStream({ autoClose: false })) digest.update(chunk);
    return { fileName: basename(path), byteSize: metadata.size, sha256: digest.digest("hex") };
  } finally { await handle.close(); }
}

type FileDigest = Awaited<ReturnType<typeof sha256File>>;

async function readBoundedJson(path: string, maximumBytes: number): Promise<unknown> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size < 2 || metadata.size > maximumBytes) {
      throw new Error(`${path} is not one bounded JSON file`);
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await handle.readFile()));
  } finally { await handle.close(); }
}

async function verifyFileBinding(
  binding: z.infer<typeof ReviewedFileBindingSchema>,
  maximumBytes: number,
  cache: Map<string, FileDigest>,
): Promise<FileDigest> {
  const actual = cache.get(binding.path) ?? await sha256File(binding.path, maximumBytes);
  cache.set(binding.path, actual);
  if (actual.byteSize !== binding.byteSize || actual.sha256 !== binding.sha256) {
    throw new Error(`reviewed source binding changed: ${basename(binding.path)}`);
  }
  return actual;
}

function samePaths(actual: string[], expected: string[], label: string): void {
  const sortedActual = [...actual].sort();
  const sortedExpected = [...expected].sort();
  if (sortedActual.length !== sortedExpected.length ||
      sortedActual.some((path, index) => path !== sortedExpected[index])) {
    throw new Error(`${label} inputs do not exactly match the reviewed CDD receipt`);
  }
}

async function verifyV2SourceEvidence(
  manifest: z.infer<typeof RockdevGeospatialBuildManifestV2Schema>,
  cache: Map<string, FileDigest>,
): Promise<Array<FileDigest & { kind: string }>> {
  const evidence = manifest.sourceEvidence;
  const associatedPaths: Array<[string, string, string]> = [
    [evidence.regionalDemTiff.path, manifest.terrain.baseDtmGeoTiffFile, "regional DEM TIFF"],
    [evidence.osmPbf.path, manifest.trails.portugalOsmPbf, "OSM PBF"],
    [evidence.aoi.park.path, manifest.aoi.park, "park AOI"],
    [evidence.aoi.land.path, manifest.aoi.land, "land AOI"],
    [evidence.aoi.acquisition.path, manifest.aoi.acquisition, "acquisition AOI"],
    [evidence.aoi.terrainSupport.path, manifest.aoi.terrainSupport, "terrain-support AOI"],
    [evidence.aoi.positiveTerrain.path, manifest.aoi.positiveTerrain, "positive-terrain raster"],
  ];
  for (const [evidencePath, inputPath, label] of associatedPaths) {
    if (evidencePath !== inputPath) throw new Error(`${label} evidence path does not match its build input`);
  }

  const reviewed = await Promise.all([
    verifyFileBinding(evidence.sourceReview, 4 * 1_048_576, cache),
    verifyFileBinding(evidence.cddReceipt, 4 * 1_048_576, cache),
    verifyFileBinding(evidence.regionalDemArchive, 8 * 1_073_741_824, cache),
    verifyFileBinding(evidence.regionalDemTiff, 8 * 1_073_741_824, cache),
    verifyFileBinding(evidence.osmPbf, 2 * 1_073_741_824, cache),
    verifyFileBinding(evidence.aoi.park, 32 * 1_048_576, cache),
    verifyFileBinding(evidence.aoi.land, 32 * 1_048_576, cache),
    verifyFileBinding(evidence.aoi.acquisition, 32 * 1_048_576, cache),
    verifyFileBinding(evidence.aoi.terrainSupport, 32 * 1_048_576, cache),
    verifyFileBinding(evidence.aoi.positiveTerrain, 32 * 1_048_576, cache),
  ]);

  const receipt = DgtCddReceiptSchema.parse(await readBoundedJson(
    evidence.cddReceipt.path,
    4 * 1_048_576,
  ));
  if (receipt.request.aoiSha256 !== evidence.aoi.acquisition.sha256) {
    throw new Error("CDD receipt is not bound to the reviewed acquisition AOI");
  }
  for (const file of receipt.files) {
    const url = new URL(file.sourceUrl);
    if (url.protocol !== "https:" || url.hostname !== "cdd.dgterritorio.gov.pt" ||
        url.username || url.password || url.search || url.hash) {
      throw new Error("CDD receipt contains a non-sanitized source URL");
    }
  }
  const receiptFilesRoot = join(dirname(evidence.cddReceipt.path), "files");
  const expectedImagery = receipt.files.filter((file) => file.collection === "ORTOS-2025");
  const expectedLidar = receipt.files.filter((file) => file.collection === "MDT-50cm");
  const receiptPath = (file: (typeof receipt.files)[number]) =>
    join(receiptFilesRoot, file.collection, file.fileName);
  samePaths(manifest.imagery.geoTiffFiles, expectedImagery.map(receiptPath), "imagery");
  samePaths(manifest.terrain.lidarDtmGeoTiffFiles, expectedLidar.map(receiptPath), "LiDAR DTM");
  for (const file of receipt.files) {
    const path = receiptPath(file);
    const digest = cache.get(path);
    if (!digest || digest.byteSize !== file.byteSize || digest.sha256 !== file.sha256) {
      throw new Error(`CDD build input does not match its receipt: ${file.fileName}`);
    }
  }

  return reviewed.map((digest, index) => ({
    ...digest,
    kind: [
      "SOURCE_REVIEW", "CDD_RECEIPT", "BASE_DTM_ARCHIVE", "BASE_DTM",
      "OSM_PBF", "AOI_PARK", "AOI_LAND", "AOI_ACQUISITION", "AOI_TERRAIN_SUPPORT",
      "AOI_POSITIVE_TERRAIN",
    ][index]!,
  }));
}

async function main(): Promise<void> {
  const arguments_ = process.argv.slice(2);
  const freshBuild = arguments_.length === 5 && arguments_[0] === "--manifest" &&
    arguments_[2] === "--output" && arguments_[4] === "--apply";
  const recoveryBuild = arguments_.length === 9 && arguments_[0] === "--manifest" &&
    arguments_[2] === "--output" && arguments_[4] === "--work" &&
    arguments_[6] === "--resume-from" &&
    ["contours", "detail-terrain", "detail-tiles", "terrain-tiles", "land-products", "dem-validation"].includes(arguments_[7] ?? "") &&
    arguments_[8] === "--apply";
  if (!freshBuild && !recoveryBuild) {
    throw new Error(
      "usage: build-geospatial-artifacts.ts --manifest /absolute/build.json --output /absolute/output " +
      "[--work /absolute/existing-work --resume-from contours|detail-terrain|detail-tiles|terrain-tiles|land-products|dem-validation] --apply",
    );
  }
  const manifest = await readBuildManifest(arguments_[1]!);
  const outputRoot = arguments_[3]!;
  if (!isAbsolute(outputRoot) || resolve(outputRoot) !== outputRoot || outputRoot === "/") {
    throw new Error("geospatial build output must be absolute, normalized, and scoped");
  }
  const outputDirectory = await open(
    outputRoot,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  try {
    if (!(await outputDirectory.stat()).isDirectory()) {
      throw new Error("geospatial build output must be one regular directory");
    }
  } finally {
    await outputDirectory.close();
  }
  const inputFiles: Array<{
    path: string;
    kind: "AOI" | "LIDAR" | "LIDAR_DTM" | "BASE_DTM" | "SATELLITE" | "IMAGERY" | "OSM_PBF";
    maximumBytes: number;
  }> = manifest.schemaVersion === 2 ? [
    ...Object.values(manifest.aoi).map((path) => ({
      path, kind: "AOI" as const, maximumBytes: 32 * 1_048_576,
    })),
    ...manifest.imagery.geoTiffFiles.map((path) => ({
      path, kind: "IMAGERY" as const, maximumBytes: 64 * 1_073_741_824,
    })),
    ...manifest.terrain.lidarDtmGeoTiffFiles.map((path) => ({
      path, kind: "LIDAR_DTM" as const, maximumBytes: 64 * 1_073_741_824,
    })),
    {
      path: manifest.terrain.baseDtmGeoTiffFile,
      kind: "BASE_DTM" as const,
      maximumBytes: 64 * 1_073_741_824,
    },
    { path: manifest.trails.portugalOsmPbf, kind: "OSM_PBF", maximumBytes: 16 * 1_073_741_824 },
  ] : [
    { path: manifest.aoiGeoJsonFile, kind: "AOI", maximumBytes: 16 * 1_048_576 },
    ...(manifest.lidarFiles ?? manifest.lidarDtmGeoTiffFiles!).map((path) => ({
      path,
      kind: manifest.lidarFiles ? "LIDAR" as const : "LIDAR_DTM" as const,
      maximumBytes: 64 * 1_073_741_824,
    })),
    ...(manifest.satelliteGeoTiffFile ? [{
      path: manifest.satelliteGeoTiffFile,
      kind: "SATELLITE" as const,
      maximumBytes: 64 * 1_073_741_824,
    }] : []),
  ];
  await Promise.all([
    ...inputFiles.map((input) => regularFile(input.path)),
    ...Object.values(manifest.tools).map(regularFile),
  ]);
  const inputs: Array<{
    fileName: string;
    byteSize: number;
    sha256: string;
    kind: "AOI" | "LIDAR" | "LIDAR_DTM" | "BASE_DTM" | "SATELLITE" | "IMAGERY" | "OSM_PBF";
  }> = [];
  const inputDigests = new Map<string, FileDigest>();
  for (const input of inputFiles) {
    const digest = await sha256File(input.path, input.maximumBytes);
    inputDigests.set(input.path, digest);
    inputs.push({
      ...digest,
      kind: input.kind,
    });
  }
  const evidence = manifest.schemaVersion === 2
    ? await verifyV2SourceEvidence(manifest, inputDigests)
    : [];
  if (recoveryBuild && manifest.schemaVersion !== 2) {
    throw new Error("recovery is supported only for the Arrábida v2 build");
  }
  const workingRoot = recoveryBuild ? arguments_[5]! : await mkdtemp(join(tmpdir(), "rockdev-geospatial-"));
  if (!isAbsolute(workingRoot) || resolve(workingRoot) !== workingRoot || workingRoot === "/") {
    throw new Error("geospatial working directory must be absolute, normalized, and scoped");
  }
  if (recoveryBuild) {
    const workingDirectory = await open(
      workingRoot,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    try {
      if (!(await workingDirectory.stat()).isDirectory()) {
        throw new Error("geospatial recovery work must be one regular directory");
      }
    } finally {
      await workingDirectory.close();
    }
  }
  const plan = geospatialCommandPlan(manifest, outputRoot, workingRoot);
  let commands = plan.commands;
  if (recoveryBuild) {
    const recovery = arguments_[7] === "dem-validation"
      ? geospatialDemValidationResumePlan(manifest as V2Manifest, outputRoot, workingRoot)
      : arguments_[7] === "land-products"
        ? geospatialLandProductsResumePlan(manifest as V2Manifest, outputRoot, workingRoot)
      : arguments_[7] === "detail-terrain"
        ? geospatialDetailTerrainResumePlan(manifest as V2Manifest, outputRoot, workingRoot)
      : arguments_[7] === "detail-tiles"
        ? geospatialDetailTilesResumePlan(manifest as V2Manifest, outputRoot, workingRoot)
      : arguments_[7] === "terrain-tiles"
        ? geospatialTerrainTilesResumePlan(manifest as V2Manifest, outputRoot, workingRoot)
        : geospatialContoursResumePlan(manifest as V2Manifest, outputRoot, workingRoot);
    const actualOutputs = (await readdir(outputRoot)).sort();
    const allowedOutputs = [...recovery.allowedOutputFileNames].sort();
    if (actualOutputs.length !== allowedOutputs.length ||
        actualOutputs.some((name, index) => name !== allowedOutputs[index])) {
      throw new Error("geospatial recovery output contains an unexpected artifact inventory");
    }
    await Promise.all([
      ...recovery.prerequisitePaths.map(regularFile),
      ...allowedOutputs.map((name) => regularFile(join(outputRoot, name))),
    ]);
    commands = recovery.commands;
  } else if ((await readdir(outputRoot)).length !== 0) {
    throw new Error("geospatial build output must be one empty regular directory");
  }
  if (plan.pdalPipeline) {
    const pipeline = await open(
      join(workingRoot, "pdal.json"),
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    try { await pipeline.writeFile(JSON.stringify(plan.pdalPipeline)); }
    finally { await pipeline.close(); }
  }
  for (const command of commands) await run(command);
  const artifacts = await Promise.all(plan.artifacts.map((path) => sha256File(path)));
  const privateArtifacts = await Promise.all(
    (plan.privateArtifacts ?? []).map((path) => sha256File(path, 64 * 1_073_741_824)),
  );
  const inventory = {
    schemaVersion: 1,
    contract: "topomare.rockdev.geospatial-source.v1",
    sourceReleaseId: manifest.sourceReleaseId,
    regionId: manifest.regionId,
    provider: manifest.provider,
    dataset: manifest.dataset,
    mapCatalogVersion: manifest.mapCatalogVersion,
    observedAt: manifest.observedAt,
    inputs,
    ...(evidence.length > 0 ? { evidence } : {}),
    artifacts,
    ...(privateArtifacts.length > 0 ? { privateArtifacts } : {}),
  };
  const inventoryPath = join(outputRoot, `${manifest.regionId}-source-manifest.json`);
  const inventoryFile = await open(
    inventoryPath,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try { await inventoryFile.writeFile(`${JSON.stringify(inventory)}\n`); }
  finally { await inventoryFile.close(); }
  process.stdout.write(`built ${artifacts.length} immutable geospatial artifacts\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main();
