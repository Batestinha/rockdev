import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { mkdtemp, open, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { IsoDateTimeSchema, NonEmptyIdentifierSchema, UuidSchema } from "@topomare/rockdev-contracts";
import { z } from "zod";

const AbsolutePathSchema = z.string().min(1).refine(
  (path) => isAbsolute(path) && resolve(path) === path,
  "path must be absolute and normalized",
);

export const RockdevGeospatialBuildManifestSchema = z.object({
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
export type RockdevGeospatialBuildManifest = z.infer<
  typeof RockdevGeospatialBuildManifestSchema
>;

export interface GeospatialCommand {
  command: string;
  arguments: string[];
}

export function geospatialCommandPlan(
  manifest: RockdevGeospatialBuildManifest,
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
  maximumBytes = 8 * 1_073_741_824,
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

async function main(): Promise<void> {
  const arguments_ = process.argv.slice(2);
  if (
    arguments_.length !== 5 || arguments_[0] !== "--manifest" ||
    arguments_[2] !== "--output" || arguments_[4] !== "--apply"
  ) {
    throw new Error(
      "usage: build-geospatial-artifacts.ts --manifest /absolute/build.json --output /absolute/output --apply",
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
    if (!(await outputDirectory.stat()).isDirectory() || (await readdir(outputRoot)).length !== 0) {
      throw new Error("geospatial build output must be one empty regular directory");
    }
  } finally {
    await outputDirectory.close();
  }
  const lidarInputFiles = manifest.lidarFiles ?? manifest.lidarDtmGeoTiffFiles!;
  await Promise.all([
    regularFile(manifest.aoiGeoJsonFile),
    ...(manifest.satelliteGeoTiffFile ? [regularFile(manifest.satelliteGeoTiffFile)] : []),
    ...lidarInputFiles.map(regularFile),
    ...Object.values(manifest.tools).map(regularFile),
  ]);
  const inputs: Array<{
    fileName: string;
    byteSize: number;
    sha256: string;
    kind: "AOI" | "LIDAR" | "LIDAR_DTM" | "SATELLITE";
  }> = [{
    ...await sha256File(manifest.aoiGeoJsonFile, 16 * 1024 * 1024),
    kind: "AOI",
  }];
  for (const path of lidarInputFiles) {
    inputs.push({
      ...await sha256File(path, 64 * 1_073_741_824),
      kind: manifest.lidarFiles ? "LIDAR" : "LIDAR_DTM",
    });
  }
  if (manifest.satelliteGeoTiffFile) {
    inputs.push({
      ...await sha256File(manifest.satelliteGeoTiffFile, 64 * 1_073_741_824),
      kind: "SATELLITE",
    });
  }
  const workingRoot = await mkdtemp(join(tmpdir(), "rockdev-geospatial-"));
  const plan = geospatialCommandPlan(manifest, outputRoot, workingRoot);
  if (plan.pdalPipeline) {
    const pipeline = await open(
      join(workingRoot, "pdal.json"),
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    try { await pipeline.writeFile(JSON.stringify(plan.pdalPipeline)); }
    finally { await pipeline.close(); }
  }
  for (const command of plan.commands) await run(command);
  const artifacts = await Promise.all(plan.artifacts.map((path) => sha256File(path)));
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
    artifacts,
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
