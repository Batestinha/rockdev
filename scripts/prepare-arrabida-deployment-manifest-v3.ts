import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  canonicalJson,
  decodeRockdevTrailRoutingGraph,
  IsoDateTimeSchema,
  RockdevGeospatialDeploymentV3Schema,
  RockdevGeoJsonAreaSchema,
  RockdevMapCatalogV1Schema,
  RockdevMapCatalogV3Schema,
  Sha256Schema,
  UuidSchema,
} from "@topomare/rockdev-contracts";
import { z } from "zod";
import { GeospatialSourceEvidenceKindSchema } from "./lib/geospatial-source-evidence.js";
import { RockdevImageryDerivationReceiptSchema } from "./lib/imagery-overview-derivation.js";

const MAXIMUM_ARTIFACT_BYTES = 64 * 1_073_741_824;
const FileBindingSchema = z.object({
  fileName: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/u),
  byteSize: z.number().int().positive().max(MAXIMUM_ARTIFACT_BYTES),
  sha256: Sha256Schema,
}).strict();
const SourceManifestSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal("topomare.rockdev.geospatial-source.v1"),
  sourceReleaseId: UuidSchema,
  regionId: z.literal("arrabida"),
  provider: z.string().trim().min(1).max(120),
  dataset: z.string().trim().min(1).max(240),
  mapCatalogVersion: z.string().trim().min(1).max(255),
  observedAt: IsoDateTimeSchema,
  inputs: z.array(z.object({
    kind: z.enum(["AOI", "LIDAR", "LIDAR_DTM", "BASE_DTM", "SATELLITE", "IMAGERY", "OSM_PBF"]),
    ...FileBindingSchema.shape,
  }).strict()).min(2).max(5_000),
  evidence: z.array(z.object({
    kind: GeospatialSourceEvidenceKindSchema,
    ...FileBindingSchema.shape,
  }).strict()).min(9).max(64),
  artifacts: z.array(FileBindingSchema).length(7),
  privateArtifacts: z.array(FileBindingSchema).max(8).optional(),
}).strict();
const AreaDocumentSchema = z.union([
  RockdevGeoJsonAreaSchema,
  z.object({ type: z.literal("Feature"), geometry: RockdevGeoJsonAreaSchema }).passthrough(),
  z.object({
    type: z.literal("FeatureCollection"),
    features: z.array(z.object({
      type: z.literal("Feature"), geometry: RockdevGeoJsonAreaSchema,
    }).passthrough()).length(1),
  }).passthrough(),
]);
const GeologyReceiptSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal("topomare.rockdev.lneg-geology-raster-receipt.v1"),
  sourceId: z.literal("arrabida-lneg-cgp50k-38b"),
  sourceVersion: z.literal("lneg-cgp50k-38b-v1"),
  sourceReviewSha256: Sha256Schema,
  imageSha256: Sha256Schema,
  worldFileSha256: Sha256Schema,
  clippedCoverageSha256: Sha256Schema,
  clippedCoverageByteSize: z.number().int().positive().max(MAXIMUM_ARTIFACT_BYTES),
  sourceCrs: z.literal("EPSG:3763"),
  targetCrs: z.literal("EPSG:3857"),
  sheet: z.literal("38-B"),
  scaleDenominator: z.literal(50_000),
  publicationYear: z.number().int().min(1800).max(2200),
  officialMetadataUrl: z.string().url(),
  useRestrictions: z.tuple([z.literal("NON_COMMERCIAL")]),
  nativePixelMetres: z.number().positive(),
  sourceRaster: z.object({ width: z.number().int().positive(), height: z.number().int().positive(),
    bandCount: z.union([z.literal(3), z.literal(4)]) }).strict(),
  minimumZoom: z.number().int().min(0).max(17),
  maximumZoom: z.number().int().min(14).max(17),
  tileSize: z.literal(256),
  format: z.literal("PNG"),
  transparent: z.literal(true),
  builderImageDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  pmtilesHeader: z.object({
    rootOffset: z.number().int().nonnegative(), rootLength: z.number().int().positive(),
    tileDataOffset: z.number().int().nonnegative(), tileDataLength: z.number().int().nonnegative(),
    minimumZoom: z.number().int(), maximumZoom: z.number().int(),
  }).strict(),
  output: FileBindingSchema.extend({ fileName: z.literal("arrabida-lneg-cgp50k-38b-v1.pmtiles") }),
  receiptSha256: Sha256Schema,
}).strict();
const TerrainReceiptSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal("topomare.rockdev.visualization-terrain-receipt.v1"),
  sourceReleaseId: z.string().trim().min(1).max(255),
  sourceSha256: Sha256Schema,
  coverageSha256: Sha256Schema,
  coverageByteSize: z.number().int().positive().max(MAXIMUM_ARTIFACT_BYTES),
  builderImageDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  implementationSha256: Sha256Schema,
  algorithm: z.literal("GAUSSIAN_SIGMA2_RADIUS6_TERRARIUM_V1"),
  sigmaPixels: z.literal(2), radiusPixels: z.literal(6),
  archiveBoundaryRule: z.literal("CLAMP"), internalMissingRule: z.literal("PRESERVE"),
  validZeroElevation: z.literal(true), zooms: z.tuple([z.literal(15), z.literal(16)]),
  z16TileCount: z.number().int().positive(),
  z15Derivation: z.literal("AVERAGE_ELEVATION_2X2"),
  encodingPrecisionMetres: z.literal(1 / 256),
  sourceVersion: z.literal("dgt-lidar-render-2m-gaussian4m-v1"),
  nativeResolutionMetres: z.literal(2), displayExaggeration: z.literal(0.75),
  output: FileBindingSchema.extend({ fileName: z.literal("arrabida-terrain-render-v1.pmtiles") }),
  receiptSha256: Sha256Schema,
}).strict();

export function validateV3DerivationSourceBindings(input: {
  sourceReleaseId: string;
  sourceEvidence: Array<{ kind: string; fileName: string; sha256: string; byteSize: number }>;
  sourcePrivateArtifacts: Array<{
    fileName: string; sha256: string; byteSize: number;
  }> | undefined;
  geologyCoverageSha256?: string | undefined;
  geologyCoverageByteSize?: number | undefined;
  terrainCoverageSha256: string;
  terrainCoverageByteSize: number;
  terrainSourceReleaseId: string;
  terrainSourceSha256: string;
}): void {
  const land = input.sourceEvidence.find((candidate) =>
    candidate.kind === "AOI_LAND" && candidate.fileName === "arrabida-land.geojson");
  const lidar = input.sourcePrivateArtifacts?.find((candidate) =>
    candidate.fileName === "arrabida-lidar-analysis-v2.cog.tif");
  if (!land || !lidar || ((input.geologyCoverageSha256 !== undefined || input.geologyCoverageByteSize !== undefined) &&
        (input.geologyCoverageSha256 !== land.sha256 || input.geologyCoverageByteSize !== land.byteSize)) ||
      input.terrainCoverageSha256 !== land.sha256 ||
      input.terrainCoverageByteSize !== land.byteSize ||
      input.terrainSourceReleaseId !== input.sourceReleaseId ||
      input.terrainSourceSha256 !== lidar.sha256) {
    throw new Error("v3 derivations differ from the source-manifest AOI or raw LiDAR binding");
  }
}

const sourceArtifactFiles = {
  imagery: "arrabida-ortofotos-2025-v1.pmtiles",
  trails: "arrabida-trails-v1.pmtiles",
  routing: "arrabida-trail-routing-v1.pbf",
  baseDem: "arrabida-base-dem-v1.pmtiles",
  detailDem: "arrabida-lidar-dem-v2.pmtiles",
  slope: "arrabida-lidar-slope-v2.pmtiles",
  contours: "arrabida-lidar-contours-v2.pmtiles",
} as const;

interface Arguments {
  sourceManifest: string;
  baseCatalog: string;
  portugalArchive: string;
  artifactRoot: string;
  aoiRoot: string;
  imageryReceipt: string;
  geologyReceipt?: string | undefined;
  terrainReceipt: string;
  catalogVersion: string;
  previousCatalogVersion: string;
  generatedAt: string;
  deploymentId: string;
  output: string;
}

function parseArguments(): Arguments {
  const names = [
    "--source-manifest", "--base-catalog", "--portugal-archive", "--artifact-root", "--aoi-root",
    "--imagery-receipt", "--geology-receipt", "--terrain-receipt", "--catalog-version",
    "--previous-catalog-version", "--generated-at", "--deployment-id", "--output",
  ];
  const values = process.argv.slice(2);
  const options = new Map<string, string>();
  if (values.length % 2 !== 0) throw new Error("v3 deployment options require values");
  for (let index = 0; index < values.length; index += 2) {
    const name = values[index]!;
    if (!names.includes(name) || options.has(name) || !values[index + 1]) {
      throw new Error("unknown, duplicate, or empty v3 deployment option");
    }
    options.set(name, values[index + 1]!);
  }
  for (const name of names.filter((name) => name !== "--geology-receipt")) {
    if (!options.has(name)) throw new Error(`missing ${name}`);
  }
  for (const name of names.filter((name) => ![
    "--catalog-version", "--previous-catalog-version", "--generated-at", "--deployment-id",
  ].includes(name))) {
    const path = options.get(name);
    if (path && (!isAbsolute(path) || resolve(path) !== path || path === "/")) {
      throw new Error("v3 deployment paths must be absolute, normalized, and scoped");
    }
  }
  return {
    sourceManifest: options.get("--source-manifest")!, baseCatalog: options.get("--base-catalog")!,
    portugalArchive: options.get("--portugal-archive")!, artifactRoot: options.get("--artifact-root")!,
    aoiRoot: options.get("--aoi-root")!, imageryReceipt: options.get("--imagery-receipt")!,
    geologyReceipt: options.get("--geology-receipt"), terrainReceipt: options.get("--terrain-receipt")!,
    catalogVersion: options.get("--catalog-version")!, previousCatalogVersion: options.get("--previous-catalog-version")!,
    generatedAt: IsoDateTimeSchema.parse(options.get("--generated-at")),
    deploymentId: UuidSchema.parse(options.get("--deployment-id")), output: options.get("--output")!,
  };
}

async function stableBytes(path: string, maximumBytes: number, ownerPrivate = false): Promise<Buffer> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.size < 1 || before.size > maximumBytes ||
        (ownerPrivate && (before.mode & 0o077) !== 0)) {
      throw new Error(`${path} is not one bounded${ownerPrivate ? " owner-private" : ""} file`);
    }
    const bytes = await handle.readFile();
    const after = await handle.stat();
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
      throw new Error(`${path} changed while it was read`);
    }
    return bytes;
  } finally { await handle.close(); }
}

async function stableJson(path: string, maximumBytes: number, ownerPrivate = false): Promise<unknown> {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(
    await stableBytes(path, maximumBytes, ownerPrivate),
  ));
}

async function verifyBinding(path: string, binding: z.infer<typeof FileBindingSchema>): Promise<void> {
  if (basename(path) !== binding.fileName) throw new Error(`artifact filename differs: ${path}`);
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.size !== binding.byteSize || before.size > MAXIMUM_ARTIFACT_BYTES) {
      throw new Error(`artifact size differs for ${binding.fileName}`);
    }
    const digest = createHash("sha256");
    for await (const chunk of handle.createReadStream({ autoClose: false })) digest.update(chunk);
    const after = await handle.stat();
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs ||
        digest.digest("hex") !== binding.sha256) throw new Error(`artifact digest differs for ${binding.fileName}`);
  } finally { await handle.close(); }
}

function area(document: z.infer<typeof AreaDocumentSchema>) {
  if (document.type === "Polygon" || document.type === "MultiPolygon") return document;
  if (document.type === "Feature") return document.geometry;
  return document.features[0]!.geometry;
}

async function boundArea(
  source: z.infer<typeof SourceManifestSchema>,
  kind: "AOI_PARK" | "AOI_LAND" | "AOI_ACQUISITION" | "AOI_TERRAIN_SUPPORT",
  fileName: string,
  root: string,
) {
  const binding = source.evidence.find((candidate) => candidate.kind === kind);
  if (!binding || binding.fileName !== fileName) throw new Error(`${kind} evidence is absent`);
  const bytes = await stableBytes(join(root, fileName), 32 * 1_048_576);
  if (bytes.byteLength !== binding.byteSize || createHash("sha256").update(bytes).digest("hex") !== binding.sha256) {
    throw new Error(`${kind} differs from its evidence binding`);
  }
  return area(AreaDocumentSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))));
}

function receiptUuid(sha256: string): string {
  const bytes = Buffer.from(sha256, "hex").subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function sha256Canonical(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

export async function prepareV3(input: Arguments) {
  const source = SourceManifestSchema.parse(await stableJson(input.sourceManifest, 2 * 1_048_576));
  if (source.mapCatalogVersion !== input.previousCatalogVersion) {
    throw new Error("v3 deployment parent differs from the reviewed source release");
  }
  const sourceArtifacts = new Map(source.artifacts.map((binding) => [binding.fileName, binding]));
  if (sourceArtifacts.size !== 7 ||
      Object.values(sourceArtifactFiles).some((fileName) => !sourceArtifacts.has(fileName))) {
    throw new Error("v3 source manifest has a missing, extra, or duplicated public artifact");
  }
  for (const binding of source.artifacts) await verifyBinding(join(input.artifactRoot, binding.fileName), binding);
  const imageryReceiptBytes = await stableBytes(input.imageryReceipt, 1_048_576, true);
  const geologyReceiptBytes = input.geologyReceipt ? await stableBytes(input.geologyReceipt, 1_048_576, true) : undefined;
  const terrainReceiptBytes = await stableBytes(input.terrainReceipt, 1_048_576, true);
  const imageryReceipt = RockdevImageryDerivationReceiptSchema.parse(JSON.parse(imageryReceiptBytes.toString("utf8")));
  const geologyReceipt = geologyReceiptBytes ? GeologyReceiptSchema.parse(JSON.parse(geologyReceiptBytes.toString("utf8"))) : undefined;
  const terrainReceipt = TerrainReceiptSchema.parse(JSON.parse(terrainReceiptBytes.toString("utf8")));
  validateV3DerivationSourceBindings({
    sourceReleaseId: source.sourceReleaseId,
    sourceEvidence: source.evidence,
    sourcePrivateArtifacts: source.privateArtifacts,
    geologyCoverageSha256: geologyReceipt?.clippedCoverageSha256,
    geologyCoverageByteSize: geologyReceipt?.clippedCoverageByteSize,
    terrainCoverageSha256: terrainReceipt.coverageSha256,
    terrainCoverageByteSize: terrainReceipt.coverageByteSize,
    terrainSourceReleaseId: terrainReceipt.sourceReleaseId,
    terrainSourceSha256: terrainReceipt.sourceSha256,
  });
  if (imageryReceipt.parent.sourceReleaseId !== source.sourceReleaseId ||
      imageryReceipt.parent.catalogVersion !== input.previousCatalogVersion ||
      imageryReceipt.parent.sha256 !== sourceArtifacts.get(sourceArtifactFiles.imagery)?.sha256) {
    throw new Error("imagery receipt differs from the v3 deployment parent");
  }
  await Promise.all([
    verifyBinding(join(input.artifactRoot, imageryReceipt.output.fileName), imageryReceipt.output),
    ...(geologyReceipt ? [verifyBinding(join(input.artifactRoot, geologyReceipt.output.fileName), geologyReceipt.output)] : []),
    verifyBinding(join(input.artifactRoot, terrainReceipt.output.fileName), terrainReceipt.output),
  ]);
  const graphBinding = sourceArtifacts.get(sourceArtifactFiles.routing)!;
  const graph = decodeRockdevTrailRoutingGraph(
    await stableBytes(join(input.artifactRoot, graphBinding.fileName), 67_108_864), 67_108_864,
  );
  const [park, land, acquisition, terrainSupport] = await Promise.all([
    boundArea(source, "AOI_PARK", "arrabida-icnf-park.geojson", input.aoiRoot),
    boundArea(source, "AOI_LAND", "arrabida-land.geojson", input.aoiRoot),
    boundArea(source, "AOI_ACQUISITION", "arrabida-acquisition-250m.geojson", input.aoiRoot),
    boundArea(source, "AOI_TERRAIN_SUPPORT", "arrabida-terrain-support-z14.geojson", input.aoiRoot),
  ]);
  const baseCatalog = RockdevMapCatalogV1Schema.parse(await stableJson(input.baseCatalog, 1_048_576));
  const portugalV1 = baseCatalog.sources.find((candidate) => candidate.sourceId === "portugal-vector");
  if (!portugalV1 || portugalV1.kind !== "VECTOR_PMTILES") throw new Error("Portugal vector source is absent");
  const portugal = {
    ...portugalV1,
    role: "VECTOR_BASEMAP" as const,
    rights: { ...portugalV1.rights, useRestrictions: [] },
  };
  await verifyBinding(input.portugalArchive, {
    fileName: "portugal.pmtiles", sha256: portugal.archiveSha256, byteSize: portugal.archiveByteSize,
  });
  const sourceReview = source.evidence.find((candidate) => candidate.kind === "SOURCE_REVIEW");
  if (!sourceReview) throw new Error("DGT source review is absent");
  const rights = {
    viewAllowed: true as const, offlineAllowed: true, analysisAllowed: true,
    redistributionAllowed: true, licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
    reviewedAt: source.observedAt, basisSha256: sourceReview.sha256, useRestrictions: [],
  };
  const osmRights = { ...rights, licenseUrl: "https://opendatacommons.org/licenses/odbl/1-0/" };
  const lnegRights = geologyReceipt ? {
    viewAllowed: true as const, offlineAllowed: true, analysisAllowed: false,
    redistributionAllowed: true, licenseUrl: geologyReceipt.officialMetadataUrl,
    reviewedAt: input.generatedAt, basisSha256: geologyReceipt.sourceReviewSha256,
    useRestrictions: ["NON_COMMERCIAL" as const],
  } : undefined;
  const binding = (name: keyof typeof sourceArtifactFiles) => sourceArtifacts.get(sourceArtifactFiles[name])!;
  const archive = (file: z.infer<typeof FileBindingSchema>) => ({
    archiveUrl: `https://rockdev.topomare.de/maps/${file.fileName}`,
    archiveSha256: file.sha256, archiveByteSize: file.byteSize,
  });
  const regionalCoverage = { type: "Polygon" as const, coordinates: [[
    [-9.84375, 37.7185903], [-8.4375, 37.7185903], [-8.4375, 38.822591],
    [-9.84375, 38.822591], [-9.84375, 37.7185903],
  ]] };
  const mainlandCoverage = { type: "Polygon" as const, coordinates: [[
    [-9.56, 36.95], [-6.19, 36.95], [-6.19, 42.16], [-9.56, 42.16], [-9.56, 36.95],
  ]] };
  const catalog = RockdevMapCatalogV3Schema.parse({
    schemaVersion: 3,
    contract: "topomare.rockdev.map-catalog.v3",
    catalogVersion: input.catalogVersion,
    generatedAt: input.generatedAt,
    areas: { park, land, acquisition, terrainSupport },
    sources: [
      portugal,
      {
        sourceId: "arrabida-ortofotos-2025", sourceVersion: imageryReceipt.output.sourceVersion,
        title: "DGT Ortofotos 2025", kind: "COMPOSITE_IMAGERY", role: "IMAGERY_BASEMAP",
        regionId: "arrabida", coverage: acquisition, minimumZoom: 8, maximumZoom: 19,
        defaultPriority: 100, attribution: { text: "Direção-Geral do Território — Ortofotos 2025",
          url: "https://dados.gov.pt/pt/datasets/ortofotos-25-cm-portugal-continental-2025" },
        rights, ...archive(imageryReceipt.output), tileSize: 256, format: "WEBP",
        online: { kind: "WMS_RASTER", coverage: mainlandCoverage, minimumZoom: 14, maximumZoom: 19,
          baseUrl: "https://cartografia.dgterritorio.gov.pt/wms/ortos2025", version: "1.1.1",
          spatialReference: "EPSG:3857", layers: "Ortos2025-RGB", styles: "",
          format: "image/jpeg", tileSize: 256 },
      },
      ...(geologyReceipt ? [{
        sourceId: geologyReceipt.sourceId, sourceVersion: geologyReceipt.sourceVersion,
        title: "Geology · LNEG 38-B", kind: "GEOLOGY_RASTER_PMTILES", role: "GEOLOGY_OVERLAY",
        regionId: "arrabida", coverage: land, minimumZoom: geologyReceipt.minimumZoom,
        maximumZoom: geologyReceipt.maximumZoom, defaultPriority: 60,
        attribution: { text: "LNEG — Carta Geológica de Portugal 38-B",
          url: geologyReceipt.officialMetadataUrl }, rights: lnegRights,
        ...archive(geologyReceipt.output), tileSize: 256, format: "PNG",
        initialOpacity: 0.55, initiallyVisible: false,
        lneg: { sheet: "38-B", scaleDenominator: 50_000,
          publicationYear: geologyReceipt.publicationYear, sourceCrs: "EPSG:3763",
          georeference: { method: "JGW_AFFINE", imageSha256: geologyReceipt.imageSha256,
            worldFileSha256: geologyReceipt.worldFileSha256,
            clippedCoverageSha256: geologyReceipt.clippedCoverageSha256 },
          officialMetadataUrl: geologyReceipt.officialMetadataUrl },
      }] : []),
      {
        sourceId: "arrabida-trails", sourceVersion: graph.graphVersion, title: "Physical trails",
        kind: "VECTOR_TRAILS_PMTILES", role: "TRAIL_OVERLAY", regionId: "arrabida",
        coverage: land, minimumZoom: 12, maximumZoom: 19, defaultPriority: 100,
        attribution: { text: "© OpenStreetMap contributors", url: "https://www.openstreetmap.org/copyright" },
        rights: osmRights, ...archive(binding("trails")), sourceLayer: "trails",
        junctionSourceLayer: "trail_junctions", sourceSnapshot: graph.sourceSnapshot,
      },
      {
        sourceId: "arrabida-base-dem", sourceVersion: "dgt-mdt10m2024-regional-v1",
        title: "Regional terrain 10 m", kind: "RASTER_DEM_PMTILES", role: "LIDAR_DEM",
        regionId: "arrabida", coverage: regionalCoverage, minimumZoom: 8, maximumZoom: 14,
        defaultPriority: 10, attribution: { text: "Direção-Geral do Território — MDT10m2024",
          url: "https://www.dgterritorio.gov.pt/" }, rights, ...archive(binding("baseDem")),
        encoding: "terrarium", tileSize: 256, verticalDatum: "CASCAIS_HEIGHT",
        resolutionClass: "BASE", nativeResolutionMetres: 10, terrainPurpose: "BOTH",
        displayExaggeration: 1,
      },
      {
        sourceId: "arrabida-lidar-dem", sourceVersion: "dgt-lidar-05m-v2",
        title: "Arrábida analytical LiDAR terrain 0.5 m", kind: "RASTER_DEM_PMTILES",
        role: "LIDAR_DEM", regionId: "arrabida", coverage: terrainSupport,
        minimumZoom: 14, maximumZoom: 18, defaultPriority: 100,
        attribution: { text: "Direção-Geral do Território — LiDAR DTM", url: "https://www.dgterritorio.gov.pt/" },
        rights, ...archive(binding("detailDem")), encoding: "terrarium", tileSize: 256,
        verticalDatum: "CASCAIS_HEIGHT", resolutionClass: "DETAIL", nativeResolutionMetres: 0.5,
        terrainPurpose: "ANALYSIS",
      },
      {
        sourceId: "arrabida-terrain-render", sourceVersion: terrainReceipt.sourceVersion,
        title: "Arrábida visualization terrain 2 m", kind: "RASTER_DEM_PMTILES",
        role: "LIDAR_DEM", regionId: "arrabida", coverage: terrainSupport,
        minimumZoom: 15, maximumZoom: 16, defaultPriority: 110,
        attribution: { text: "Direção-Geral do Território — LiDAR visualization terrain",
          url: "https://www.dgterritorio.gov.pt/" }, rights, ...archive(terrainReceipt.output),
        encoding: "terrarium", tileSize: 256, verticalDatum: "CASCAIS_HEIGHT",
        resolutionClass: "RENDER", nativeResolutionMetres: 2,
        terrainPurpose: "VISUALIZATION", displayExaggeration: terrainReceipt.displayExaggeration,
        derivation: { algorithm: terrainReceipt.algorithm,
          sourceReleaseId: terrainReceipt.sourceReleaseId, sourceSha256: terrainReceipt.sourceSha256,
          receiptSha256: terrainReceipt.receiptSha256 },
      },
      {
        sourceId: "arrabida-lidar-slope", sourceVersion: "dgt-lidar-slope-v2",
        title: "Arrábida LiDAR slope", kind: "RASTER_PMTILES", role: "LIDAR_SLOPE",
        regionId: "arrabida", coverage: land, minimumZoom: 11, maximumZoom: 18,
        defaultPriority: 50, attribution: { text: "Direção-Geral do Território — LiDAR-derived slope",
          url: "https://www.dgterritorio.gov.pt/" }, rights, ...archive(binding("slope")),
        tileSize: 256, format: "PNG",
      },
      {
        sourceId: "arrabida-lidar-contours", sourceVersion: "dgt-lidar-contours-v2",
        title: "Arrábida 2 m contours", kind: "VECTOR_PMTILES", role: "LIDAR_CONTOURS",
        regionId: "arrabida", coverage: land, minimumZoom: 10, maximumZoom: 18,
        defaultPriority: 50, attribution: { text: "Direção-Geral do Território — LiDAR-derived contours",
          url: "https://www.dgterritorio.gov.pt/" }, rights, ...archive(binding("contours")),
        sourceLayer: "contours",
      },
    ],
    trailRoutingGraph: { contract: graph.contract, graphVersion: graph.graphVersion,
      ...archive(binding("routing")), sourceSnapshot: graph.sourceSnapshot, coverage: land,
      nodeCount: graph.nodes.length, edgeCount: graph.edges.length },
  });
  const publicBindings: Array<[string, z.infer<typeof FileBindingSchema>]> = [
    ["portugal-vector", { fileName: "portugal.pmtiles", sha256: portugal.archiveSha256,
      byteSize: portugal.archiveByteSize }],
    ["arrabida-ortofotos-2025", imageryReceipt.output],
    ...(geologyReceipt ? [["arrabida-lneg-cgp50k-38b", geologyReceipt.output] as [string, z.infer<typeof FileBindingSchema>]] : []),
    ["arrabida-trails", binding("trails")], ["arrabida-trail-routing", binding("routing")],
    ["arrabida-base-dem", binding("baseDem")], ["arrabida-lidar-dem", binding("detailDem")],
    ["arrabida-terrain-render", terrainReceipt.output], ["arrabida-lidar-slope", binding("slope")],
    ["arrabida-lidar-contours", binding("contours")],
  ];
  const artifacts = publicBindings.map(([sourceId, file]) => ({
    artifactId: sourceId, sourceId,
    acquisitionUrl: `https://rockdev.topomare.de/acquisition/${file.fileName}`,
    fileName: file.fileName, sha256: file.sha256, byteSize: file.byteSize,
  }));
  const receipt = (
    kind: "IMAGERY_OVERVIEW" | "GEOLOGY_RASTER" | "TERRAIN_RENDER",
    raw: Buffer,
    toolImageDigest: string,
    inputs: Array<{ artifactId: string; sha256: string }>,
    outputs: Array<{ artifactId: string; sha256: string }>,
    parameters: unknown,
  ) => {
    const receiptSha256 = createHash("sha256").update(raw).digest("hex");
    return { receiptId: receiptUuid(receiptSha256), kind, toolImageDigest, inputs, outputs,
      parametersSha256: sha256Canonical(parameters), receiptSha256 };
  };
  const derivationReceipts = [
    receipt("IMAGERY_OVERVIEW", imageryReceiptBytes,
      imageryReceipt.toolchain.builderImage.split("@")[1]!,
      [{ artifactId: "arrabida-ortofotos-2025-parent", sha256: imageryReceipt.parent.sha256 }],
      [{ artifactId: "arrabida-ortofotos-2025", sha256: imageryReceipt.output.sha256 }],
      imageryReceipt.validation),
    ...(geologyReceipt && geologyReceiptBytes ? [receipt("GEOLOGY_RASTER", geologyReceiptBytes, geologyReceipt.builderImageDigest,
      [
        { artifactId: "protected:lneg-38b-jpg", sha256: geologyReceipt.imageSha256 },
        { artifactId: "protected:lneg-38b-jgw", sha256: geologyReceipt.worldFileSha256 },
        { artifactId: "aoi:arrabida-land", sha256: geologyReceipt.clippedCoverageSha256 },
      ], [{ artifactId: geologyReceipt.sourceId, sha256: geologyReceipt.output.sha256 }],
      { minimumZoom: geologyReceipt.minimumZoom, maximumZoom: geologyReceipt.maximumZoom,
        nativePixelMetres: geologyReceipt.nativePixelMetres })] : []),
    receipt("TERRAIN_RENDER", terrainReceiptBytes, terrainReceipt.builderImageDigest,
      [{ artifactId: "protected:dgt-lidar-raw", sha256: terrainReceipt.sourceSha256 }],
      [{ artifactId: "arrabida-terrain-render", sha256: terrainReceipt.output.sha256 }],
      { algorithm: terrainReceipt.algorithm, sigmaPixels: 2, radiusPixels: 6,
        z15Derivation: terrainReceipt.z15Derivation }),
  ];
  return RockdevGeospatialDeploymentV3Schema.parse({
    schemaVersion: 3, contract: "topomare.rockdev.geospatial-deployment.v3",
    deploymentId: input.deploymentId, environment: "PRODUCTION", usageClass: "NON_COMMERCIAL",
    publicMapOrigin: "https://rockdev.topomare.de",
    previousCatalogVersion: input.previousCatalogVersion,
    changedCatalogIds: ["arrabida-ortofotos-2025", ...(geologyReceipt ? ["arrabida-lneg-cgp50k-38b"] : []), "arrabida-terrain-render"],
    changedArtifactIds: ["arrabida-ortofotos-2025", ...(geologyReceipt ? ["arrabida-lneg-cgp50k-38b"] : []), "arrabida-terrain-render"],
    catalog, artifacts, derivationReceipts, generatedAt: input.generatedAt,
  });
}

async function main(): Promise<void> {
  const input = parseArguments();
  const deployment = await prepareV3(input);
  const output = await open(input.output,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await output.writeFile(`${JSON.stringify(deployment, null, 2)}\n`);
    await output.sync();
  } finally { await output.close(); }
  process.stdout.write(`${input.output}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main();
