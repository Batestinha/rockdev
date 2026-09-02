import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  IsoDateTimeSchema,
  RockdevGeoJsonAreaSchema,
  RockdevMapCatalogV1Schema,
  RockdevMapCatalogV2Schema,
  decodeRockdevTrailRoutingGraph,
} from "@topomare/rockdev-contracts";
import { z } from "zod";
import { RockdevGeospatialDeploymentManifestSchema } from "./publish-geospatial-map-data.js";
import { GeospatialSourceEvidenceKindSchema } from "./lib/geospatial-source-evidence.js";
import { RockdevImageryDerivationReceiptSchema } from "./lib/imagery-overview-derivation.js";

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
const OVERVIEW_CATALOG_VERSION =
  "arrabida-dgt-ortofotos-lidar-trails-2026-09-02-v3" as const;
const OVERVIEW_PARENT_CATALOG_VERSION =
  "arrabida-dgt-ortofotos-lidar-trails-2026-08-30-v2" as const;
const BindingSchema = z.object({
  fileName: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/u),
  byteSize: z.number().int().positive().max(64 * 1_073_741_824),
  sha256: Sha256Schema,
}).strict();
const SourceManifestSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal("topomare.rockdev.geospatial-source.v1"),
  sourceReleaseId: z.string().uuid(),
  regionId: z.literal("arrabida"),
  provider: z.string().trim().min(1).max(120),
  dataset: z.string().trim().min(1).max(240),
  mapCatalogVersion: z.string().trim().min(1).max(255),
  observedAt: IsoDateTimeSchema,
  inputs: z.array(z.object({
    kind: z.enum(["AOI", "LIDAR", "LIDAR_DTM", "BASE_DTM", "SATELLITE", "IMAGERY", "OSM_PBF"]),
    ...BindingSchema.shape,
  }).strict()).min(2).max(5_000),
  evidence: z.array(z.object({
    kind: GeospatialSourceEvidenceKindSchema,
    ...BindingSchema.shape,
  }).strict()).min(9).max(64),
  artifacts: z.array(BindingSchema).length(7),
  privateArtifacts: z.array(BindingSchema).max(8).optional(),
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

const artifactFiles = {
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
  imageryReceipt?: string;
  catalogVersion?: string;
  previousCatalogVersion?: string;
  generatedAt: string;
  output: string;
}

function argumentsFromProcess(): Arguments {
  const values = process.argv.slice(2);
  const legacyFlags = [
    "--source-manifest", "--base-catalog", "--portugal-archive", "--artifact-root",
    "--aoi-root", "--generated-at", "--output",
  ];
  const overviewFlags = [
    "--source-manifest", "--base-catalog", "--portugal-archive", "--artifact-root",
    "--aoi-root", "--imagery-receipt", "--catalog-version", "--previous-catalog-version",
    "--generated-at", "--output",
  ];
  const legacy = values.length === legacyFlags.length * 2 &&
    legacyFlags.every((flag, index) => values[index * 2] === flag);
  const overview = values.length === overviewFlags.length * 2 &&
    overviewFlags.every((flag, index) => values[index * 2] === flag);
  if (!legacy && !overview) {
    throw new Error(
      "usage: prepare-arrabida-deployment-manifest.ts --source-manifest /abs/source.json " +
      "--base-catalog /abs/base.json --portugal-archive /abs/portugal.pmtiles " +
      "--artifact-root /abs/artifacts --aoi-root /abs/aoi " +
      "[--imagery-receipt /abs/receipt.json --catalog-version VERSION " +
      "--previous-catalog-version VERSION] --generated-at ISO_TIME --output /abs/new.json",
    );
  }
  const paths = [
    values[1]!, values[3]!, values[5]!, values[7]!, values[9]!,
    ...(overview ? [values[11]!, values[19]!] : [values[13]!]),
  ];
  if (paths.some((path) => !isAbsolute(path) || resolve(path) !== path || path === "/")) {
    throw new Error("deployment manifest paths must be absolute, normalized, and scoped");
  }
  const common = {
    sourceManifest: values[1]!, baseCatalog: values[3]!, portugalArchive: values[5]!,
    artifactRoot: values[7]!, aoiRoot: values[9]!,
  };
  if (overview) {
    return {
      ...common,
      imageryReceipt: values[11]!,
      catalogVersion: z.literal(OVERVIEW_CATALOG_VERSION).parse(values[13]),
      previousCatalogVersion: z.literal(OVERVIEW_PARENT_CATALOG_VERSION).parse(values[15]),
      generatedAt: IsoDateTimeSchema.parse(values[17]),
      output: values[19]!,
    };
  }
  return {
    ...common,
    generatedAt: IsoDateTimeSchema.parse(values[11]), output: values[13]!,
  };
}

async function stableBytes(
  path: string,
  maximumBytes: number,
  ownerPrivate = false,
): Promise<Uint8Array> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.size < 1 || before.size > maximumBytes ||
        (ownerPrivate && (before.mode & 0o077) !== 0)) {
      throw new Error(`${path} is not one bounded regular file`);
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

async function stableJson(path: string, maximumBytes: number): Promise<unknown> {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(
    await stableBytes(path, maximumBytes),
  ));
}

async function verifyBinding(path: string, binding: z.infer<typeof BindingSchema>): Promise<void> {
  if (basename(path) !== binding.fileName) throw new Error(`artifact filename differs: ${path}`);
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.size !== binding.byteSize || before.size < 1 ||
        before.size > 64 * 1_073_741_824) {
      throw new Error(`artifact size differs from source manifest: ${binding.fileName}`);
    }
    const digest = createHash("sha256");
    for await (const chunk of handle.createReadStream({ autoClose: false })) digest.update(chunk);
    const after = await handle.stat();
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs ||
        digest.digest("hex") !== binding.sha256) {
      throw new Error(`artifact differs from source manifest: ${binding.fileName}`);
    }
  } finally { await handle.close(); }
}

async function readBoundBinding(
  path: string,
  binding: z.infer<typeof BindingSchema>,
  maximumBytes: number,
): Promise<Uint8Array> {
  if (binding.byteSize > maximumBytes) throw new Error(`${binding.fileName} exceeds its read bound`);
  const bytes = await stableBytes(path, maximumBytes);
  if (basename(path) !== binding.fileName || bytes.byteLength !== binding.byteSize ||
      createHash("sha256").update(bytes).digest("hex") !== binding.sha256) {
    throw new Error(`artifact differs from source manifest: ${binding.fileName}`);
  }
  return bytes;
}

function areaFromDocument(document: z.infer<typeof AreaDocumentSchema>) {
  if (document.type === "Polygon" || document.type === "MultiPolygon") return document;
  if (document.type === "Feature") return document.geometry;
  return document.features[0]!.geometry;
}

async function readBoundArea(
  source: z.infer<typeof SourceManifestSchema>,
  kind: "AOI_PARK" | "AOI_LAND" | "AOI_ACQUISITION" | "AOI_TERRAIN_SUPPORT",
  expectedFileName: string,
  aoiRoot: string,
) {
  const binding = source.evidence.find((entry) => entry.kind === kind);
  if (!binding || binding.fileName !== expectedFileName) throw new Error(`${kind} binding is absent`);
  const path = join(aoiRoot, expectedFileName);
  const bytes = await readBoundBinding(path, binding, 32 * 1_048_576);
  return areaFromDocument(AreaDocumentSchema.parse(JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(bytes),
  )));
}

async function main(): Promise<void> {
  const input = argumentsFromProcess();
  const source = SourceManifestSchema.parse(await stableJson(input.sourceManifest, 1_048_576));
  const artifactByName = new Map(source.artifacts.map((artifact) => [artifact.fileName, artifact]));
  if (artifactByName.size !== Object.keys(artifactFiles).length ||
      Object.values(artifactFiles).some((fileName) => !artifactByName.has(fileName))) {
    throw new Error("source manifest has a missing, extra, or duplicated public artifact");
  }
  const artifacts = {} as Record<keyof typeof artifactFiles, z.infer<typeof BindingSchema>>;
  for (const [name, fileName] of Object.entries(artifactFiles) as Array<
    [keyof typeof artifactFiles, string]
  >) {
    const binding = artifactByName.get(fileName)!;
    await verifyBinding(join(input.artifactRoot, fileName), binding);
    artifacts[name] = binding;
  }
  let deployedImagery = artifacts.imagery;
  let derivationReceipt: ReturnType<typeof RockdevImageryDerivationReceiptSchema.parse> | undefined;
  let derivationReceiptBinding: { fileName: string; sha256: string; byteSize: number } | undefined;
  if (input.imageryReceipt) {
    const receiptBytes = await stableBytes(input.imageryReceipt, 1_048_576, true);
    derivationReceipt = RockdevImageryDerivationReceiptSchema.parse(JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(receiptBytes),
    ));
    if (!input.catalogVersion || !input.previousCatalogVersion ||
        input.previousCatalogVersion !== source.mapCatalogVersion ||
        derivationReceipt.parent.sourceReleaseId !== source.sourceReleaseId ||
        derivationReceipt.parent.catalogVersion !== input.previousCatalogVersion ||
        derivationReceipt.parent.fileName !== artifacts.imagery.fileName ||
        derivationReceipt.parent.sha256 !== artifacts.imagery.sha256 ||
        derivationReceipt.parent.byteSize !== artifacts.imagery.byteSize) {
      throw new Error("imagery derivation receipt does not bind the reviewed source release");
    }
    deployedImagery = {
      fileName: derivationReceipt.output.fileName,
      sha256: derivationReceipt.output.sha256,
      byteSize: derivationReceipt.output.byteSize,
    };
    await verifyBinding(join(input.artifactRoot, deployedImagery.fileName), deployedImagery);
    derivationReceiptBinding = {
      fileName: basename(input.imageryReceipt),
      sha256: createHash("sha256").update(receiptBytes).digest("hex"),
      byteSize: receiptBytes.byteLength,
    };
    if (derivationReceiptBinding.fileName !== "arrabida-ortofotos-2025-v2.receipt.json") {
      throw new Error("imagery derivation receipt has an unexpected immutable filename");
    }
  }
  const deployedArtifacts = { ...artifacts, imagery: deployedImagery };
  const graph = decodeRockdevTrailRoutingGraph(await readBoundBinding(
    join(input.artifactRoot, artifacts.routing.fileName), artifacts.routing, 67_108_864,
  ), 67_108_864);
  const [park, land, acquisition, terrainSupport] = await Promise.all([
    readBoundArea(source, "AOI_PARK", "arrabida-icnf-park.geojson", input.aoiRoot),
    readBoundArea(source, "AOI_LAND", "arrabida-land.geojson", input.aoiRoot),
    readBoundArea(source, "AOI_ACQUISITION", "arrabida-acquisition-250m.geojson", input.aoiRoot),
    readBoundArea(source, "AOI_TERRAIN_SUPPORT", "arrabida-terrain-support-z14.geojson", input.aoiRoot),
  ]);
  const baseCatalog = RockdevMapCatalogV1Schema.parse(await stableJson(input.baseCatalog, 1_048_576));
  const portugal = baseCatalog.sources.find((candidate) => candidate.sourceId === "portugal-vector");
  if (!portugal || portugal.kind !== "VECTOR_PMTILES") {
    throw new Error("reviewed Portugal vector source is absent from the base catalog");
  }
  await verifyBinding(input.portugalArchive, {
    fileName: "portugal.pmtiles", byteSize: portugal.archiveByteSize, sha256: portugal.archiveSha256,
  });
  const review = source.evidence.find((entry) => entry.kind === "SOURCE_REVIEW");
  if (!review) throw new Error("source-review evidence binding is absent");
  const rights = {
    viewAllowed: true as const, offlineAllowed: true, analysisAllowed: true,
    redistributionAllowed: true, licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
    reviewedAt: source.observedAt, basisSha256: review.sha256,
  };
  const osmRights = {
    ...rights, licenseUrl: "https://opendatacommons.org/licenses/odbl/1-0/",
  };
  const mapUrl = (fileName: string) => `https://rockdev.topomare.de/maps/${fileName}`;
  const artifactSource = (name: keyof typeof artifactFiles) => ({
    archiveUrl: mapUrl(deployedArtifacts[name].fileName),
    archiveSha256: deployedArtifacts[name].sha256,
    archiveByteSize: deployedArtifacts[name].byteSize,
  });
  const regionalCoverage = {
    type: "Polygon" as const,
    coordinates: [[
      [-9.84375, 37.7185903], [-8.4375, 37.7185903],
      [-8.4375, 38.822591], [-9.84375, 38.822591], [-9.84375, 37.7185903],
    ]],
  };
  const mainlandCoverage = {
    type: "Polygon" as const,
    coordinates: [[
      [-9.56, 36.95], [-6.19, 36.95], [-6.19, 42.16], [-9.56, 42.16], [-9.56, 36.95],
    ]],
  };
  const catalog = RockdevMapCatalogV2Schema.parse({
    schemaVersion: 2,
    contract: "topomare.rockdev.map-catalog.v2",
    catalogVersion: input.catalogVersion ?? source.mapCatalogVersion,
    generatedAt: input.generatedAt,
    areas: { park, land, acquisition, terrainSupport },
    sources: [
      portugal,
      {
        sourceId: "arrabida-ortofotos-2025",
        sourceVersion: derivationReceipt?.output.sourceVersion ?? "dgt-ortofotos-2025-webp95-v1",
        title: "DGT Ortofotos 2025", kind: "COMPOSITE_IMAGERY", role: "IMAGERY_BASEMAP",
        regionId: "arrabida", coverage: acquisition,
        minimumZoom: derivationReceipt?.output.minimumZoom ?? 14, maximumZoom: 19,
        defaultPriority: 100,
        attribution: { text: "Direção-Geral do Território — Ortofotos 2025", url: "https://dados.gov.pt/pt/datasets/ortofotos-25-cm-portugal-continental-2025" },
        rights, ...artifactSource("imagery"), tileSize: 256, format: "WEBP",
        online: {
          kind: "WMS_RASTER", coverage: mainlandCoverage, minimumZoom: 14, maximumZoom: 19,
          baseUrl: "https://cartografia.dgterritorio.gov.pt/wms/ortos2025", version: "1.1.1",
          spatialReference: "EPSG:3857", layers: "Ortos2025-RGB", styles: "",
          format: "image/jpeg", tileSize: 256,
        },
      },
      {
        sourceId: "arrabida-trails", sourceVersion: graph.graphVersion,
        title: "Physical trails", kind: "VECTOR_TRAILS_PMTILES", role: "TRAIL_OVERLAY",
        regionId: "arrabida", coverage: land, minimumZoom: 12, maximumZoom: 19,
        defaultPriority: 100,
        attribution: { text: "© OpenStreetMap contributors", url: "https://www.openstreetmap.org/copyright" },
        rights: osmRights, ...artifactSource("trails"), sourceLayer: "trails",
        junctionSourceLayer: "trail_junctions", sourceSnapshot: graph.sourceSnapshot,
      },
      {
        sourceId: "arrabida-base-dem", sourceVersion: "dgt-mdt10m2024-regional-v1",
        title: "Regional terrain 10 m", kind: "RASTER_DEM_PMTILES", role: "LIDAR_DEM",
        regionId: "arrabida", coverage: regionalCoverage, minimumZoom: 8, maximumZoom: 14,
        defaultPriority: 10,
        attribution: { text: "Direção-Geral do Território — MDT10m2024", url: "https://www.dgterritorio.gov.pt/" },
        rights, ...artifactSource("baseDem"), encoding: "terrarium", tileSize: 256,
        verticalDatum: "CASCAIS_HEIGHT", resolutionClass: "BASE", nativeResolutionMetres: 10,
      },
      {
        sourceId: "arrabida-lidar-dem", sourceVersion: "dgt-lidar-05m-v2",
        title: "Arrábida LiDAR terrain 0.5 m", kind: "RASTER_DEM_PMTILES", role: "LIDAR_DEM",
        regionId: "arrabida", coverage: terrainSupport, minimumZoom: 14, maximumZoom: 18,
        defaultPriority: 100,
        attribution: { text: "Direção-Geral do Território — LiDAR DTM", url: "https://www.dgterritorio.gov.pt/" },
        rights, ...artifactSource("detailDem"), encoding: "terrarium", tileSize: 256,
        verticalDatum: "CASCAIS_HEIGHT", resolutionClass: "DETAIL", nativeResolutionMetres: 0.5,
      },
      {
        sourceId: "arrabida-lidar-slope", sourceVersion: "dgt-lidar-slope-v2",
        title: "Arrábida LiDAR slope", kind: "RASTER_PMTILES", role: "LIDAR_SLOPE",
        regionId: "arrabida", coverage: land, minimumZoom: 11, maximumZoom: 18,
        defaultPriority: 50,
        attribution: { text: "Direção-Geral do Território — LiDAR-derived slope", url: "https://www.dgterritorio.gov.pt/" },
        rights, ...artifactSource("slope"), tileSize: 256, format: "PNG",
      },
      {
        sourceId: "arrabida-lidar-contours", sourceVersion: "dgt-lidar-contours-v2",
        title: "Arrábida 2 m contours", kind: "VECTOR_PMTILES", role: "LIDAR_CONTOURS",
        regionId: "arrabida", coverage: land, minimumZoom: 10, maximumZoom: 18,
        defaultPriority: 50,
        attribution: { text: "Direção-Geral do Território — LiDAR-derived contours", url: "https://www.dgterritorio.gov.pt/" },
        rights, ...artifactSource("contours"), sourceLayer: "contours",
      },
    ],
    trailRoutingGraph: {
      contract: graph.contract, graphVersion: graph.graphVersion,
      ...artifactSource("routing"), sourceSnapshot: graph.sourceSnapshot,
      coverage: land, nodeCount: graph.nodes.length, edgeCount: graph.edges.length,
    },
  });
  const artifactOrder: Array<[string, keyof typeof artifactFiles]> = [
    ["arrabida-ortofotos-2025", "imagery"], ["arrabida-trails", "trails"],
    ["arrabida-trail-routing", "routing"], ["arrabida-base-dem", "baseDem"],
    ["arrabida-lidar-dem", "detailDem"], ["arrabida-lidar-slope", "slope"],
    ["arrabida-lidar-contours", "contours"],
  ];
  const baseDeployment = {
    publicMapOrigin: "https://rockdev.topomare.de",
    catalog,
    artifacts: [
      {
        sourceId: "portugal-vector",
        acquisitionUrl: "https://rockdev.topomare.de/acquisition/portugal.pmtiles",
        fileName: "portugal.pmtiles", sha256: portugal.archiveSha256,
        byteSize: portugal.archiveByteSize,
      },
      ...artifactOrder.map(([sourceId, name]) => ({
        sourceId,
        acquisitionUrl: `https://rockdev.topomare.de/acquisition/${deployedArtifacts[name].fileName}`,
        fileName: deployedArtifacts[name].fileName,
        sha256: deployedArtifacts[name].sha256,
        byteSize: deployedArtifacts[name].byteSize,
      })),
    ],
  };
  const deployment = RockdevGeospatialDeploymentManifestSchema.parse(
    derivationReceipt && derivationReceiptBinding && input.previousCatalogVersion
      ? {
        schemaVersion: 2,
        contract: "topomare.rockdev.geospatial-deployment.v2",
        previousCatalogVersion: input.previousCatalogVersion,
        changedSourceIds: ["arrabida-ortofotos-2025"],
        ...baseDeployment,
        imageryDerivationReceipt: {
          ...derivationReceiptBinding,
          receipt: derivationReceipt,
        },
      }
      : {
        schemaVersion: 1,
        contract: "topomare.rockdev.geospatial-deployment.v1",
        ...baseDeployment,
      },
  );
  const output = await open(
    input.output,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    await output.writeFile(`${JSON.stringify(deployment, null, 2)}\n`);
    await output.sync();
  } finally { await output.close(); }
  process.stdout.write(`${input.output}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await main();
}
