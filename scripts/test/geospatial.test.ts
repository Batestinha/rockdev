import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ROCKDEV_MAP_CATALOG_CONTRACT,
  RockdevMapCatalogV1Schema,
  RockdevMapSourceV1Schema,
} from "@topomare/rockdev-contracts";
import {
  buildDetectorRun,
  compactCnnProbability,
  terrainHeuristic,
} from "../build-terrain-detector-run.js";
import { contourWindows } from "../build-contours-bounded.js";
import {
  ACQUISITION_MAX_ATTEMPTS,
  ACQUISITION_RANGE_BYTES,
  MAXIMUM_MANIFEST_BYTES,
  publishGeospatialMapData,
  RockdevGeospatialDeploymentManifestSchema,
} from "../publish-geospatial-map-data.js";
import {
  geospatialContoursResumePlan,
  geospatialCommandPlan,
  geospatialDemValidationResumePlan,
  geospatialDetailTerrainResumePlan,
  geospatialDetailTilesResumePlan,
  geospatialLandProductsResumePlan,
  geospatialTerrainTilesResumePlan,
  RockdevGeospatialBuildManifestSchema,
} from "../build-geospatial-artifacts.js";
import {
  hasNearZeroNeighbourhood,
  landAreaContainsGuardedTilePixel,
  landAreaContains,
  parseLandAreaDocument,
  positiveTerrainSupportsLand,
  validateCompleteRectangularPyramid,
} from "../validate-dem-pmtiles.js";
import {
  enumerateArchiveTiles,
  tilePixelLatitude,
  tilePixelLongitude,
} from "../lib/local-pmtiles.js";
import { tileIdToZxy, zxyToTileId, type Header, type PMTiles } from "pmtiles";
import { assembleMapCatalog } from "../assemble-map-catalog.js";
import {
  GeospatialUpstreamValidationManifestSchema,
  validateGeospatialUpstreams,
} from "../validate-geospatial-upstreams.js";
import { GeospatialSourceEvidenceKindSchema } from "../lib/geospatial-source-evidence.js";
import { normalizePhysicalAccessWay } from "../build-trail-artifacts.js";
import { validateV3DerivationSourceBindings } from
  "../prepare-arrabida-deployment-manifest-v3.js";

const coverage = {
  type: "Polygon" as const,
  coordinates: [[
    [-9.2, 38.3] as [number, number], [-8.7, 38.3] as [number, number],
    [-8.7, 38.7] as [number, number], [-9.2, 38.7] as [number, number],
    [-9.2, 38.3] as [number, number],
  ]],
};

const temporaryRoots: string[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(temporaryRoots.splice(0).map((path) => rm(path, { recursive: true })));
});

function patch() {
  return {
    location: { type: "Point" as const, coordinates: [-8.98, 38.5] as [number, number] },
    footprint: coverage,
    candidateKind: "BOULDER_CLUSTER" as const,
    channels: {
      slope: Array(256).fill(0.8) as number[],
      roughness: Array(256).fill(0.8) as number[],
      localRelief: Array(256).fill(0.8) as number[],
      curvature: Array(256).fill(0.8) as number[],
    },
  };
}

const model = {
  schemaVersion: 1 as const,
  contract: "topomare.rockdev.terrain-cnn.v1" as const,
  modelVersion: "arrabida-compact-cnn-v1",
  inputSize: 16 as const,
  channelOrder: ["slope", "roughness", "localRelief", "curvature"] as
    ["slope", "roughness", "localRelief", "curvature"],
  filters: [{
    bias: 0,
    kernels: {
      slope: Array(9).fill(0) as number[],
      roughness: Array(9).fill(0) as number[],
      localRelief: Array(9).fill(0) as number[],
      curvature: Array(9).fill(0) as number[],
    },
  }],
  denseWeights: [1],
  denseBias: 0,
};

describe("Arrábida geospatial build boundary", () => {
  it("admits the reviewed detailed deployment-manifest envelope", () => {
    expect(MAXIMUM_MANIFEST_BYTES).toBe(8 * 1024 * 1024);
    expect(ACQUISITION_RANGE_BYTES).toBe(8 * 1024 * 1024);
    expect(ACQUISITION_MAX_ATTEMPTS).toBe(5);
  });

  it("admits reviewed positive-terrain source evidence", () => {
    expect(GeospatialSourceEvidenceKindSchema.parse("AOI_POSITIVE_TERRAIN"))
      .toBe("AOI_POSITIVE_TERRAIN");
  });

  it("binds v3 geology and terrain derivations to the source-manifest AOI and raw LiDAR", () => {
    const landSha256 = "a".repeat(64);
    const lidarSha256 = "b".repeat(64);
    const binding = {
      sourceReleaseId: "00000000-0000-4000-8000-000000000001",
      sourceEvidence: [{
        kind: "AOI_LAND",
        fileName: "arrabida-land.geojson",
        sha256: landSha256,
        byteSize: 1,
      }],
      sourcePrivateArtifacts: [{
        fileName: "arrabida-lidar-analysis-v2.cog.tif",
        sha256: lidarSha256,
        byteSize: 1,
      }],
      geologyCoverageSha256: landSha256,
      geologyCoverageByteSize: 1,
      terrainCoverageSha256: landSha256,
      terrainCoverageByteSize: 1,
      terrainSourceReleaseId: "00000000-0000-4000-8000-000000000001",
      terrainSourceSha256: lidarSha256,
    };
    expect(() => validateV3DerivationSourceBindings(binding)).not.toThrow();
    expect(() => validateV3DerivationSourceBindings({
      ...binding,
      terrainCoverageSha256: "c".repeat(64),
    })).toThrow(/source-manifest AOI/u);
    expect(() => validateV3DerivationSourceBindings({
      ...binding,
      geologyCoverageByteSize: 2,
    })).toThrow(/source-manifest AOI/u);
  });

  it("partitions contour cells once with one shared raster row per seam", () => {
    const windows = contourWindows(5_000, 2_048);
    expect(windows).toEqual([
      { yOffset: 0, rowCount: 2_049 },
      { yOffset: 2_048, rowCount: 2_049 },
      { yOffset: 4_096, rowCount: 904 },
    ]);
    const cellRows = windows.flatMap((window) => Array.from(
      { length: window.rowCount - 1 },
      (_unused, index) => window.yOffset + index,
    ));
    expect(cellRows).toHaveLength(4_999);
    expect(new Set(cellRows).size).toBe(4_999);
    expect(cellRows[0]).toBe(0);
    expect(cellRows.at(-1)).toBe(4_998);
  });

  it("walks actual PMTiles leaf entries and expands run lengths deterministically", async () => {
    const firstTileId = zxyToTileId(4, 7, 6);
    const header = {
      numAddressedTiles: 2,
      rootDirectoryOffset: 127,
      rootDirectoryLength: 10,
      leafDirectoryOffset: 1_000,
    } as Header;
    const archive = {
      source: {},
      cache: {
        getDirectory: async (_source: unknown, offset: number) => offset === 127
          ? [{ tileId: firstTileId, offset: 20, length: 8, runLength: 0 }]
          : [{ tileId: firstTileId, offset: 0, length: 10, runLength: 2 }],
      },
    } as unknown as PMTiles;
    const actual = await enumerateArchiveTiles({
      archive, header, close: async () => undefined,
    });
    expect(actual.map(({ z, x, y }) => [z, x, y])).toEqual([
      tileIdToZxy(firstTileId), tileIdToZxy(firstTileId + 1),
    ]);
  });

  it("records the development storage incident and fail-closed mitigation", async () => {
    const incident = JSON.parse(await readFile(new URL(
      "../../ops/geospatial/evidence/development-storage-incident-2026-08-29.json",
      import.meta.url,
    ), "utf8"));
    expect(incident).toMatchObject({
      contract: "topomare.rockdev.development-storage-incident.v1",
      diagnosis: { confidence: "HIGH" },
      recovery: {
        transport: { driver: "usb-storage", queueDepth: 1 },
        filesystem: { secondE2fsckExit: 0 },
      },
      prevention: {
        smartd: { enabled: true, explicitSatMonitoring: true },
        acquisitionWriter: {
          maximumBytesPerSecond: 16 * 1_048_576,
          durableSyncIntervalBytes: 16 * 1_048_576,
          minimumFreeBytes: 128 * 1_073_741_824,
          fatalStorageErrorsAreNotRetried: true,
        },
      },
    });
  });

  it("accepts the normalized one-feature AOI documents used by the build", () => {
    expect(parseLandAreaDocument({
      type: "FeatureCollection",
      features: [{ type: "Feature", properties: {}, geometry: coverage }],
    })).toEqual(coverage);
    expect(() => parseLandAreaDocument({
      type: "FeatureCollection",
      features: [],
    })).toThrow();
  });

  it("indexes detailed land rings without changing the even-odd containment result", () => {
    const ring = Array.from({ length: 1_024 }, (_unused, index) => {
      const angle = index / 1_024 * Math.PI * 2;
      const radius = 1 + 0.12 * Math.sin(angle * 17);
      return [Math.cos(angle) * radius, Math.sin(angle) * radius] as [number, number];
    });
    ring.push(ring[0]!);
    const hole: [number, number][] = [
      [-0.2, -0.2], [0.2, -0.2], [0.2, 0.2], [-0.2, 0.2], [-0.2, -0.2],
    ];
    const area = { type: "Polygon" as const, coordinates: [ring, hole] };
    const referenceRingContains = (point: [number, number], coordinates: [number, number][]) => {
      let inside = false;
      for (let current = 0, previous = coordinates.length - 1;
        current < coordinates.length; previous = current++) {
        const [x, y] = coordinates[current]!;
        const [previousX, previousY] = coordinates[previous]!;
        if ((y > point[1]) !== (previousY > point[1]) &&
            point[0] < (previousX - x) * (point[1] - y) / (previousY - y) + x) {
          inside = !inside;
        }
      }
      return inside;
    };
    for (let yIndex = 0; yIndex <= 40; yIndex += 1) {
      for (let xIndex = 0; xIndex <= 40; xIndex += 1) {
        const point: [number, number] = [-1.25 + xIndex / 16, -1.25 + yIndex / 16];
        const expected = referenceRingContains(point, ring) &&
          !referenceRingContains(point, hole);
        expect(landAreaContains(area, point)).toBe(expected);
      }
    }
  });

  it("distinguishes guarded interior DEM zeros from shoreline quantization", () => {
    const tile = { z: 15, x: 15_567, y: 12_583 };
    const area: { type: "Polygon"; coordinates: [number, number][][] } = {
      type: "Polygon" as const,
      coordinates: [[
        [tilePixelLongitude(tile, 50), tilePixelLatitude(tile, 50)],
        [tilePixelLongitude(tile, 150), tilePixelLatitude(tile, 50)],
        [tilePixelLongitude(tile, 150), tilePixelLatitude(tile, 150)],
        [tilePixelLongitude(tile, 50), tilePixelLatitude(tile, 150)],
        [tilePixelLongitude(tile, 50), tilePixelLatitude(tile, 50)],
      ]],
    };
    expect(landAreaContainsGuardedTilePixel(area, tile, 100, 100)).toBe(true);
    expect(landAreaContains(area, [
      tilePixelLongitude(tile, 149.5), tilePixelLatitude(tile, 100.5),
    ])).toBe(true);
    expect(landAreaContainsGuardedTilePixel(area, tile, 149, 100)).toBe(false);
  });

  it("distinguishes a datum crossing from a flat zero-elevation void", () => {
    const crossing = new Uint8Array(25);
    crossing[2 * 5 + 2] = 1;
    expect(hasNearZeroNeighbourhood(crossing, 5, 2, 2)).toBe(false);
    const voidPatch = new Uint8Array(25);
    for (let y = 1; y <= 3; y += 1) {
      for (let x = 1; x <= 3; x += 1) voidPatch[y * 5 + x] = 1;
    }
    expect(hasNearZeroNeighbourhood(voidPatch, 5, 2, 2)).toBe(true);
    expect(hasNearZeroNeighbourhood(voidPatch, 5, 1, 1)).toBe(false);
    expect(positiveTerrainSupportsLand(Array(9).fill(0.051), 0.05)).toBe(true);
    expect(positiveTerrainSupportsLand([
      ...Array(8).fill(10), 0,
    ], 0.05)).toBe(false);
  });

  it("rejects holes and whole extra edge rows in an otherwise rectangular DEM pyramid", () => {
    const tiles = [
      ...[0, 1].flatMap((x) => [0, 1].map((y) => ({ z: 1, x, y }))),
      ...[1, 2].flatMap((x) => [1, 2].map((y) => ({ z: 2, x, y }))),
    ];
    const bounds = {
      west: -10, south: -10, east: 10, north: 10, minimumZoom: 1, maximumZoom: 2,
    };
    expect(() => validateCompleteRectangularPyramid(tiles, bounds)).not.toThrow();
    expect(() => validateCompleteRectangularPyramid(
      tiles.filter((tile) => !(tile.z === 2 && tile.x === 2 && tile.y === 2)), bounds,
    )).toThrow(/not rectangular|missing tile/u);
    expect(() => validateCompleteRectangularPyramid([
      ...tiles, { z: 2, x: 1, y: 3 }, { z: 2, x: 2, y: 3 },
    ], bounds)).toThrow(/tightly cover/u);
    expect(() => validateCompleteRectangularPyramid([...tiles, tiles[0]!], bounds))
      .toThrow(/duplicate/u);
  });

  it("keeps the documented build and deployment manifests schema-valid", async () => {
    const build = JSON.parse(await readFile(new URL(
      "../../ops/geospatial/build-manifest.example.json",
      import.meta.url,
    ), "utf8"));
    const deployment = JSON.parse(await readFile(new URL(
      "../../ops/geospatial/deployment-manifest.example.json",
      import.meta.url,
    ), "utf8"));
    const overviewDeployment = JSON.parse(await readFile(new URL(
      "../../ops/geospatial/deployment-manifest.arrabida-v3.example.json",
      import.meta.url,
    ), "utf8"));
    expect(RockdevGeospatialBuildManifestSchema.parse(build).regionId).toBe("arrabida");
    expect(RockdevGeospatialDeploymentManifestSchema.parse(deployment).catalog.sources).toHaveLength(5);
    const parsedOverview = RockdevGeospatialDeploymentManifestSchema.parse(overviewDeployment);
    expect(parsedOverview.schemaVersion).toBe(2);
    expect(parsedOverview.catalog.catalogVersion)
      .toBe("arrabida-dgt-ortofotos-lidar-trails-2026-09-02-v3");
    const receiptless = structuredClone(overviewDeployment) as Record<string, unknown>;
    receiptless.schemaVersion = 1;
    receiptless.contract = "topomare.rockdev.geospatial-deployment.v1";
    delete receiptless.previousCatalogVersion;
    delete receiptless.changedSourceIds;
    delete receiptless.imageryDerivationReceipt;
    expect(() => RockdevGeospatialDeploymentManifestSchema.parse(receiptless))
      .toThrow(/requires deployment manifest v2/u);
  });

  it("plans high-quality imagery, regional/detail terrain, and physical trails for catalog v2", async () => {
    const manifest = RockdevGeospatialBuildManifestSchema.parse(JSON.parse(await readFile(new URL(
      "../../ops/geospatial/build-manifest.arrabida-v2.example.json",
      import.meta.url,
    ), "utf8")));
    expect(manifest.schemaVersion).toBe(2);
    if (manifest.schemaVersion !== 2) throw new Error("expected Arrábida v2 build manifest");
    const plan = geospatialCommandPlan(manifest, "/output", "/work");
    expect(plan.artifacts).toEqual([
      "/output/arrabida-ortofotos-2025-v1.pmtiles",
      "/output/arrabida-trails-v1.pmtiles",
      "/output/arrabida-trail-routing-v1.pbf",
      "/output/arrabida-base-dem-v1.pmtiles",
      "/output/arrabida-lidar-dem-v2.pmtiles",
      "/output/arrabida-lidar-slope-v2.pmtiles",
      "/output/arrabida-lidar-contours-v2.pmtiles",
    ]);
    expect(plan.privateArtifacts).toEqual([
      "/output/arrabida-lidar-analysis-v2.cog.tif",
      "/output/arrabida-access-ways-v1.geojson",
    ]);
    const accessProjection = plan.commands.find((command) =>
      command.command.endsWith("ogr2ogr") &&
      command.arguments.includes("/output/arrabida-access-ways-v1.geojson"));
    expect(accessProjection?.arguments).toEqual(expect.arrayContaining([
      "-s_srs", "EPSG:4326", "-t_srs", "EPSG:3763",
    ]));
    const imageryWarp = plan.commands.find((command) => command.command.endsWith("gdalwarp") &&
      command.arguments.at(-1) === "/work/ortofotos-2025-epsg3857.tif");
    expect(imageryWarp?.arguments).toEqual(expect.arrayContaining([
      "-tr", "0.29858214173896974", "0.29858214173896974", "-tap",
    ]));
    const imageryTranslate = plan.commands.find((command) =>
      command.command.endsWith("gdal_translate") &&
      command.arguments.includes("/work/ortofotos-2025.mbtiles"));
    expect(imageryTranslate?.arguments).toEqual(expect.arrayContaining([
      "-co", "TILE_FORMAT=WEBP", "-co", "QUALITY=95",
      "-co", "ZOOM_LEVEL_STRATEGY=LOWER",
    ]));
    const imageryValidation = plan.commands.find((command) =>
      command.arguments.includes("/workspace/scripts/validate-imagery-pmtiles.ts"));
    expect(imageryValidation?.arguments).toEqual(expect.arrayContaining([
      "--source", "/work/ortofotos-2025-epsg3857.tif",
      "--mean-ssim", "0.99", "--minimum-ssim", "0.98",
    ]));
    const largeRasterWriters = plan.commands.filter((command) =>
      command.command.endsWith("gdalwarp") || command.command.endsWith("gdaldem"));
    expect(largeRasterWriters).toHaveLength(7);
    for (const writer of largeRasterWriters) {
      expect(writer.arguments).toEqual(expect.arrayContaining(["-co", "BIGTIFF=YES"]));
    }
    expect(largeRasterWriters.flatMap((writer) => writer.arguments)).not.toContain("-zero_for_flat");
    const composite = plan.commands.find((command) =>
      command.command.endsWith("gdalbuildvrt") &&
      command.arguments.includes("/work/terrain-detail-composite.vrt"));
    expect(composite?.arguments.slice(-2)).toEqual([
      "/work/terrain-base-10m-epsg3763.tif",
      "/work/lidar-detail-zero-masked.vrt",
    ]);
    const zeroMask = plan.commands.find((command) =>
      command.command.endsWith("gdalbuildvrt") &&
      command.arguments.includes("/work/lidar-detail-zero-masked.vrt"));
    expect(zeroMask?.arguments).toEqual([
      "-overwrite", "-srcnodata", "1.401298464324817e-45", "-vrtnodata", "0",
      "/work/lidar-detail-zero-masked.vrt", "/work/lidar-detail-05m-epsg3763.tif",
    ]);
    const lidarVrt = plan.commands.find((command) =>
      command.command.endsWith("gdalbuildvrt") &&
      command.arguments.includes("/work/lidar-dtm-05m.vrt"));
    expect(lidarVrt?.arguments).toEqual(expect.arrayContaining([
      "-srcnodata", "-999", "-vrtnodata", "-999",
    ]));
    const regionalWarp = plan.commands.find((command) =>
      command.command.endsWith("gdalwarp") &&
      command.arguments.at(-1) === "/work/terrain-base-10m-epsg3763.tif");
    expect(regionalWarp?.arguments).toEqual(expect.arrayContaining([
      "-te_srs", "EPSG:4326", "-te",
      "-9.84375", "37.7185903", "-8.4375", "38.8225910",
      "-srcnodata", "-9999", "-dstnodata", "0",
    ]));
    const detailWarp = plan.commands.find((command) =>
      command.command.endsWith("gdalwarp") &&
      command.arguments.at(-1) === "/work/lidar-detail-05m-epsg3763.tif");
    expect(detailWarp?.arguments).toEqual(expect.arrayContaining([
      "-r", "near", "-srcnodata", "-999", "-dstnodata", "0",
    ]));
    const demValidators = plan.commands.filter((command) =>
      command.arguments.includes("/workspace/scripts/validate-dem-pmtiles.ts"));
    expect(demValidators).toHaveLength(2);
    for (const validator of demValidators) {
      expect(validator.arguments).toEqual(expect.arrayContaining([
        "--positive-terrain", "/input/aoi/arrabida-terrestrial-mask-source-5m.tif",
        "--positive-terrain-threshold", "0.05",
        "--gdal-location-info", "/opt/geospatial/bin/gdallocationinfo",
      ]));
    }
    expect(composite?.arguments).toEqual(expect.arrayContaining([
      "-overwrite", "-srcnodata", "0", "-vrtnodata", "0",
    ]));
    const slopeWarp = plan.commands.find((command) =>
      command.command.endsWith("gdalwarp") &&
      command.arguments.at(-1) === "/work/lidar-slope-epsg3857.tif");
    expect(slopeWarp?.arguments).toEqual(expect.arrayContaining([
      "-srcnodata", "-9999", "-dstnodata", "0",
    ]));
    const contours = plan.commands.find((command) =>
      command.arguments.includes("/workspace/scripts/build-contours-bounded.ts"));
    expect(contours?.arguments).toEqual(expect.arrayContaining([
      "--source", "/work/lidar-dtm-05m.vrt",
      "--output", "/work/lidar-contours-2m.bounded.raw.geojsonseq",
      "--gdal-contour", "/opt/geospatial/bin/gdal_contour",
      "--interval", "2", "--nodata", "-999", "--chunk-rows", "2048",
    ]));
    expect(plan.commands.flatMap((command) => command.arguments)).not.toContain("GPKG");
    const recovery = geospatialContoursResumePlan(manifest, "/output", "/work");
    expect(recovery.allowedOutputFileNames).toEqual(["arrabida-ortofotos-2025-v1.pmtiles"]);
    expect(recovery.prerequisitePaths).toEqual([
      "/work/ortofotos-2025-epsg3857.tif",
      "/work/lidar-dtm-05m.vrt",
      "/work/terrain-base-10m-epsg3857.tif",
      "/work/terrain-detail-epsg3857.tif",
      "/work/lidar-slope-epsg3857.tif",
    ]);
    expect(recovery.commands[0]?.arguments).toEqual(expect.arrayContaining([
      "/workspace/scripts/validate-imagery-pmtiles.ts",
    ]));
    expect(recovery.commands.filter((command) =>
      command.command.endsWith("gdalinfo"))).toHaveLength(5);
    expect(recovery.commands.some((command) =>
      command.command.endsWith("gdalwarp") &&
      command.arguments.includes("/work/ortofotos-2025-epsg3857.tif"))).toBe(false);
    expect(recovery.commands.some((command) =>
      command.arguments.includes("/workspace/scripts/build-contours-bounded.ts"))).toBe(true);
    const demTiles = plan.commands.filter((command) =>
      command.command === "/workspace/scripts/build-resumable-dem-mbtiles.py");
    expect(demTiles).toHaveLength(2);
    expect(demTiles[0]?.arguments).toEqual([
      "--source", "/work/terrain-base-10m-epsg3857.tif",
      "--output", "/work/terrain-base.mbtiles",
      "--minimum-zoom", "8", "--maximum-zoom", "14",
      "--base-value", "-32768", "--interval", "0.00390625",
      "--format", "png", "--workers", "2", "--commit-tiles", "256", "--apply",
    ]);
    expect(demTiles[1]?.arguments).toEqual([
      "--source", "/work/terrain-detail-epsg3857.tif",
      "--output", "/work/terrain-detail.mbtiles",
      "--minimum-zoom", "14", "--maximum-zoom", "18",
      "--base-value", "-32768", "--interval", "0.00390625",
      "--format", "png", "--workers", "2", "--commit-tiles", "256", "--apply",
    ]);
    const terrainRecovery = geospatialTerrainTilesResumePlan(manifest, "/output", "/work");
    expect(terrainRecovery.allowedOutputFileNames).toEqual([
      "arrabida-ortofotos-2025-v1.pmtiles",
    ]);
    expect(terrainRecovery.prerequisitePaths).toEqual([
      "/work/ortofotos-2025-epsg3857.tif",
      "/work/lidar-dtm-05m.vrt",
      "/work/terrain-base-10m-epsg3857.tif",
      "/work/terrain-detail-epsg3857.tif",
      "/work/lidar-slope-epsg3857.tif",
      "/work/lidar-contours-2m.geojsonseq",
    ]);
    expect(terrainRecovery.commands.filter((command) =>
      command.command.endsWith("gdalinfo"))).toHaveLength(5);
    expect(terrainRecovery.commands.filter((command) =>
      command.command === "/workspace/scripts/build-resumable-dem-mbtiles.py")).toHaveLength(2);
    expect(terrainRecovery.commands.some((command) =>
      command.arguments.includes("/workspace/scripts/build-contours-bounded.ts"))).toBe(false);
    const detailRecovery = geospatialDetailTerrainResumePlan(manifest, "/output", "/work");
    expect(detailRecovery.allowedOutputFileNames).toEqual([
      "arrabida-ortofotos-2025-v1.pmtiles",
    ]);
    expect(detailRecovery.prerequisitePaths).toEqual([
      "/work/ortofotos-2025-epsg3857.tif",
      "/work/lidar-dtm-05m.vrt",
      "/work/terrain-base-10m-epsg3763.tif",
      "/work/terrain-base-10m-epsg3857.tif",
      "/work/lidar-slope-epsg3857.tif",
      "/work/terrain-base.mbtiles",
      "/work/lidar-slope.mbtiles",
      "/work/lidar-contours.mbtiles",
    ]);
    expect(detailRecovery.commands.filter((command) =>
      command.command === "/workspace/scripts/build-resumable-dem-mbtiles.py")).toHaveLength(1);
    expect(detailRecovery.commands.some((command) =>
      command.command.endsWith("gdalwarp") &&
      command.arguments.at(-1) === "/work/lidar-detail-05m-epsg3763.tif")).toBe(true);
    expect(detailRecovery.commands.some((command) =>
      command.command.endsWith("gdalbuildvrt") &&
      command.arguments.includes("/work/lidar-detail-zero-masked.vrt"))).toBe(true);
    expect(detailRecovery.commands.filter((command) =>
      command.arguments[0] === "convert" &&
      command.arguments.some((argument) => argument.endsWith(".pmtiles")))).toHaveLength(5);
    const detailTilesRecovery = geospatialDetailTilesResumePlan(manifest, "/output", "/work");
    expect(detailTilesRecovery.allowedOutputFileNames).toEqual([
      "arrabida-ortofotos-2025-v1.pmtiles",
    ]);
    expect(detailTilesRecovery.prerequisitePaths).toEqual([
      "/work/ortofotos-2025-epsg3857.tif",
      "/work/lidar-dtm-05m.vrt",
      "/work/terrain-detail-epsg3857.tif",
      "/work/terrain-base.mbtiles",
      "/work/lidar-slope.mbtiles",
      "/work/lidar-contours.mbtiles",
    ]);
    expect(detailTilesRecovery.commands.filter((command) =>
      command.command === "/workspace/scripts/build-resumable-dem-mbtiles.py")).toHaveLength(1);
    expect(detailTilesRecovery.commands.some((command) =>
      command.command.endsWith("gdalwarp"))).toBe(false);
    const validationRecovery = geospatialDemValidationResumePlan(manifest, "/output", "/work");
    expect(validationRecovery.allowedOutputFileNames.sort()).toEqual([
      "arrabida-base-dem-v1.pmtiles",
      "arrabida-lidar-contours-v2.pmtiles",
      "arrabida-lidar-dem-v2.pmtiles",
      "arrabida-lidar-slope-v2.pmtiles",
      "arrabida-ortofotos-2025-v1.pmtiles",
    ]);
    expect(validationRecovery.prerequisitePaths).toEqual([
      "/work/ortofotos-2025-epsg3857.tif",
      "/work/lidar-dtm-05m.vrt",
    ]);
    expect(validationRecovery.commands.filter((command) =>
      command.arguments.includes("/workspace/scripts/validate-dem-pmtiles.ts"))).toHaveLength(2);
    expect(validationRecovery.commands.some((command) =>
      command.arguments.includes("/work/lidar-slope.mbtiles"))).toBe(false);
    const landRecovery = geospatialLandProductsResumePlan(manifest, "/output", "/work");
    expect(landRecovery.allowedOutputFileNames).toEqual([
      "arrabida-ortofotos-2025-v1.pmtiles",
      "arrabida-base-dem-v1.pmtiles",
      "arrabida-lidar-dem-v2.pmtiles",
    ]);
    expect(landRecovery.prerequisitePaths).toEqual([
      "/work/ortofotos-2025-epsg3857.tif",
      "/work/lidar-dtm-05m.vrt",
      "/work/lidar-slope-epsg3763.tif",
      "/work/lidar-contours-2m.bounded.raw.geojsonseq",
      "/work/terrain-base.mbtiles",
      "/work/terrain-detail.mbtiles",
    ]);
    expect(landRecovery.commands.filter((command) =>
      command.command.endsWith("gdalinfo"))).toHaveLength(3);
    expect(landRecovery.commands.some((command) =>
      command.command.endsWith("gdalwarp") &&
      command.arguments.at(-1) === "/work/lidar-slope-epsg3857.tif")).toBe(true);
    expect(landRecovery.commands.some((command) =>
      command.arguments.includes("/workspace/scripts/build-contours-bounded.ts"))).toBe(false);
    expect(landRecovery.commands.some((command) =>
      command.command === "/workspace/scripts/build-resumable-dem-mbtiles.py")).toBe(false);
    expect(landRecovery.commands.filter((command) =>
      command.arguments[0] === "convert" &&
      command.arguments.some((argument) => argument.endsWith(".pmtiles")))).toHaveLength(3);
    const imageryOverviews = plan.commands.find((command) =>
      command.command.endsWith("gdaladdo") &&
      command.arguments.includes("/work/ortofotos-2025.mbtiles"));
    expect(imageryOverviews?.arguments.slice(3)).toEqual(["2", "4", "8", "16", "32"]);
    const slopeOverviews = plan.commands.find((command) =>
      command.command.endsWith("gdaladdo") &&
      command.arguments.includes("/work/lidar-slope.mbtiles"));
    expect(slopeOverviews?.arguments.slice(3)).toEqual([
      "2", "4", "8", "16", "32", "64", "128",
    ]);
    expect(plan.commands.some((command) => command.arguments.includes(
      "/input/terrain/MDT10m2024_PTcontinente.tif",
    ))).toBe(true);
    const osmCommands = plan.commands.filter((command) => command.command.endsWith("osmium"));
    expect(osmCommands).toHaveLength(2);
    expect(osmCommands[0]?.arguments).toEqual(expect.arrayContaining([
      "extract", "--strategy", "complete_ways", "--option", "relations=false",
      "--polygon", "/input/aoi/arrabida-terrain-support-z14.geojson",
      "--output", "/work/arrabida-spatial-ways.osm.pbf",
      "/input/osm/portugal-260828.osm.pbf",
    ]));
    expect(osmCommands[1]?.arguments).toEqual(expect.arrayContaining([
      "export", "--index-type", "sparse_file_array,/work/arrabida-osm-node-locations.idx",
      "--geometry-types", "linestring", "--attributes", "id", "--stop-on-error",
      "/work/arrabida-spatial-ways.osm.pbf",
    ]));
    expect(osmCommands.flatMap((command) => command.arguments)).not.toContain("tags-filter");
    expect(plan.commands.find((command) => command.command.endsWith("tippecanoe") &&
      command.arguments.includes("/work/trails.mbtiles"))?.arguments).toContain("--drop-rate=0");
    const deployment = RockdevGeospatialDeploymentManifestSchema.parse(JSON.parse(await readFile(
      new URL("../../ops/geospatial/deployment-manifest.arrabida-v2.example.json", import.meta.url),
      "utf8",
    )));
    expect(deployment.catalog.schemaVersion).toBe(2);
    expect(deployment.artifacts).toHaveLength(8);
    const imagery = deployment.catalog.sources.find((source) =>
      source.sourceId === "arrabida-ortofotos-2025");
    expect(imagery?.kind).toBe("COMPOSITE_IMAGERY");
    if (imagery?.kind !== "COMPOSITE_IMAGERY") throw new Error("expected composite imagery");
    expect(imagery.online).toMatchObject({
      kind: "WMS_RASTER",
      baseUrl: "https://cartografia.dgterritorio.gov.pt/wms/ortos2025",
      layers: "Ortos2025-RGB",
      format: "image/jpeg",
    });
  });

  it("retains physical road access while excluding motorways and pseudo-highways", () => {
    expect(normalizePhysicalAccessWay({ "@id": "way/1", highway: "path", access: "private" }))
      .toMatchObject({ highway: "path", accessClass: "PRIVATE" });
    expect(normalizePhysicalAccessWay({ "@id": "way/2", highway: "primary" }))
      .toMatchObject({ highway: "primary", accessClass: "UNKNOWN" });
    for (const highway of ["motorway", "motorway_link", "construction", "proposed", "platform", "abandoned"]) {
      expect(normalizePhysicalAccessWay({ "@id": "way/3", highway })).toBeUndefined();
    }
  });

  it("binds the reviewed DGT online source and accepts derived DTM input", async () => {
    const [reviewBytes, sourceBytes, buildBytes] = await Promise.all([
      readFile(new URL(
        "../../ops/geospatial/evidence/dgt-source-review-2026-08-28.json",
        import.meta.url,
      )),
      readFile(new URL(
        "../../ops/geospatial/map-source.dgt-ortosat2023.json",
        import.meta.url,
      )),
      readFile(new URL(
        "../../ops/geospatial/build-manifest.dgt-arrabida.example.json",
        import.meta.url,
      )),
    ]);
    const source = RockdevMapSourceV1Schema.parse(JSON.parse(sourceBytes.toString("utf8")));
    expect(source.kind).toBe("WMS_RASTER");
    expect(source.rights.offlineAllowed).toBe(false);
    expect(source.rights.basisSha256).toBe(createHash("sha256").update(reviewBytes).digest("hex"));

    const build = RockdevGeospatialBuildManifestSchema.parse(JSON.parse(buildBytes.toString("utf8")));
    const plan = geospatialCommandPlan(build, "/output", "/work");
    expect(plan.pdalPipeline).toBeUndefined();
    expect(plan.commands[0]).toMatchObject({
      command: "/opt/geospatial/bin/gdalwarp",
    });
    expect(plan.commands[0]?.arguments).toContain("/input/REPLACE_WITH_CDD_DTM50CM_GEOTIFF.tif");
    expect(plan.commands.find((command) => command.command.endsWith("gdal_contour"))?.arguments)
      .toContain("/work/contours-epsg3763-2m.tif");
    expect(plan.commands.find((command) =>
      command.arguments.includes("/work/contours-epsg3763-2m.tif") &&
      command.command.endsWith("gdalwarp")
    )?.arguments).toEqual(expect.arrayContaining(["-tr", "2", "2", "-tap"]));
    expect(plan.commands.find((command) => command.command.endsWith("ogr2ogr"))?.arguments)
      .toEqual(expect.arrayContaining(["-t_srs", "EPSG:4326"]));
    expect(plan.commands.find((command) => command.command.endsWith("rio"))?.arguments)
      .toEqual(expect.arrayContaining([
        "--workers", "1", "--min-z", "8", "--max-z", "18", "--format", "png",
        "/work/dtm-epsg3857.tif", "/work/dem.mbtiles",
      ]));
    expect(plan.commands.find((command) => command.command.endsWith("gdaladdo"))?.arguments)
      .toEqual(expect.arrayContaining(["-r", "average", "/work/slope.mbtiles", "1024"]));
    expect(plan.artifacts).toEqual([
      "/output/arrabida-lidar-dem.pmtiles",
      "/output/arrabida-lidar-slope.pmtiles",
      "/output/arrabida-lidar-contours.pmtiles",
    ]);
  });

  it("binds the Arrábida LiDAR map sources to the built release artifacts", async () => {
    const [reviewBytes, sourcesBytes] = await Promise.all([
      readFile(new URL(
        "../../ops/geospatial/evidence/dgt-source-review-2026-08-28.json",
        import.meta.url,
      )),
      readFile(new URL(
        "../../ops/geospatial/map-sources.dgt-arrabida-lidar-2026-08-28.json",
        import.meta.url,
      )),
    ]);
    const sources = (JSON.parse(sourcesBytes.toString("utf8")) as unknown[])
      .map((source) => RockdevMapSourceV1Schema.parse(source));
    expect(sources.map((source) => source.role)).toEqual([
      "LIDAR_DEM", "LIDAR_SLOPE", "LIDAR_CONTOURS",
    ]);
    expect(sources.map((source) => [source.minimumZoom, source.maximumZoom])).toEqual([
      [8, 18], [11, 18], [10, 16],
    ]);
    expect(sources.map((source) => {
      if (!("archiveByteSize" in source)) throw new Error("expected one hosted LiDAR source");
      return [source.archiveByteSize, source.archiveSha256];
    })).toEqual([
      [509_557_371, "b939163d0e3fb9141b7d1c2647949368ec0c7d45c6e29a9341ae0b07776823b9"],
      [217_668_689, "fb1ddf30aea9c9b7c87d1631478b70d075400b5bae911b9c56c1c3f39a4333fa"],
      [14_476_172, "a128e8112ce8eda8bd7d56656126fa74a832cc88ef40cea56564df6a8c6cd62a"],
    ]);
    const reviewDigest = createHash("sha256").update(reviewBytes).digest("hex");
    expect(sources.every((source) => source.rights.basisSha256 === reviewDigest)).toBe(true);
    expect(sources.every((source) => source.rights.redistributionAllowed)).toBe(true);
  });

  it("assembles the reviewed DGT WMS into an existing immutable catalog", async () => {
    const [baseCatalogBytes, sourceBytes, liveCatalogBytes] = await Promise.all([
      readFile(new URL(
        "../../ops/geospatial/base-catalog.rockdev-portugal.json",
        import.meta.url,
      )),
      readFile(new URL(
        "../../ops/geospatial/map-source.dgt-ortosat2023.json",
        import.meta.url,
      )),
      readFile(new URL(
        "../../ops/geospatial/catalog.dgt-live.json",
        import.meta.url,
      )),
    ]);
    const base = RockdevMapCatalogV1Schema.parse(JSON.parse(baseCatalogBytes.toString("utf8")));
    const source = RockdevMapSourceV1Schema.parse(JSON.parse(sourceBytes.toString("utf8")));
    const catalog = assembleMapCatalog({
      base,
      additions: [source],
      catalogVersion: "arrabida-dgt-2026-08-28",
      generatedAt: "2026-08-27T23:21:33.000Z",
    });
    expect(catalog.sources.at(-1)?.sourceId).toBe("dgt-ortosat2023-rgb");
    expect(catalog).toEqual(RockdevMapCatalogV1Schema.parse(
      JSON.parse(liveCatalogBytes.toString("utf8")),
    ));
    expect(() => assembleMapCatalog({
      base: catalog,
      additions: [source],
      catalogVersion: "duplicate",
      generatedAt: "2026-08-27T23:08:47.000Z",
    })).toThrow(/already exists/u);
  });

  it("validates upstream documents and a CORS-enabled WMS without live services", async () => {
    const validationBytes = await readFile(new URL(
      "../../ops/geospatial/upstream-validation.dgt.json",
      import.meta.url,
    ));
    expect(GeospatialUpstreamValidationManifestSchema.parse(
      JSON.parse(validationBytes.toString("utf8")),
    ).documents).toHaveLength(4);

    const manifest = GeospatialUpstreamValidationManifestSchema.parse({
      schemaVersion: 1,
      contract: "topomare.rockdev.geospatial-upstream-validation.v1",
      documents: [{
        probeId: "document",
        url: "https://example.test/evidence",
        maximumBytes: 1_024,
        expectedFragments: ["reviewed evidence"],
      }],
      wms: {
        probeId: "wms",
        baseUrl: "https://example.test/wms",
        version: "1.1.1",
        layer: "imagery",
        spatialReference: "EPSG:3857",
        format: "image/jpeg",
        tileSize: 256,
        sampleBbox: [0, 0, 1, 1],
        maximumCapabilitiesBytes: 1_024,
        maximumMapBytes: 1_024,
        expectedCorsAllowOrigin: "*",
      },
    });
    const fetchImplementation = async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("request=GetMap")) {
        return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), {
          headers: { "content-type": "image/jpeg", "access-control-allow-origin": "*" },
        });
      }
      if (url.includes("request=GetCapabilities")) {
        return new Response("<Name>imagery</Name><CRS>EPSG:3857</CRS>", {
          headers: { "content-type": "text/xml" },
        });
      }
      return new Response("reviewed evidence", { headers: { "content-type": "text/plain" } });
    };
    const report = await validateGeospatialUpstreams(manifest, {
      fetchImplementation: fetchImplementation as typeof fetch,
      retrievedAt: "2026-08-27T23:08:47.000Z",
    });
    expect(report.probes).toHaveLength(3);
    expect(report.probes.at(-1)?.contentType).toBe("image/jpeg");
  });

  it("plans ground-classified LiDAR, terrain, contour, and satellite artifacts", () => {
    const tool = (name: string) => `/opt/geospatial/bin/${name}`;
    const manifest = RockdevGeospatialBuildManifestSchema.parse({
      schemaVersion: 1,
      contract: "topomare.rockdev.geospatial-build.v1",
      sourceReleaseId: "00000000-0000-4000-8000-000000000001",
      regionId: "arrabida",
      provider: "Reviewed provider",
      dataset: "Reviewed release",
      mapCatalogVersion: "arrabida-2026-08",
      observedAt: "2026-08-27T12:00:00.000Z",
      lidarHorizontalCrs: "EPSG:3763",
      lidarBounds: [100_000, 100_000, 130_000, 130_000],
      aoiGeoJsonFile: "/input/arrabida.geojson",
      lidarFiles: ["/input/lidar-1.laz", "/input/lidar-2.laz"],
      satelliteGeoTiffFile: "/input/satellite.tif",
      tools: {
        pdal: tool("pdal"),
        gdalwarp: tool("gdalwarp"),
        gdaldem: tool("gdaldem"),
        gdalContour: tool("gdal_contour"),
        gdalTranslate: tool("gdal_translate"),
        gdalAddo: tool("gdaladdo"),
        ogr2ogr: tool("ogr2ogr"),
        rio: tool("rio"),
        tippecanoe: tool("tippecanoe"),
        pmtiles: tool("pmtiles"),
      },
    });
    const plan = geospatialCommandPlan(manifest, "/output", "/work");
    expect(JSON.stringify(plan.pdalPipeline)).toContain("filters.smrf");
    expect(plan.commands.map((command) => command.command)).toEqual(expect.arrayContaining([
      tool("pdal"), tool("gdalwarp"), tool("gdaldem"), tool("gdal_contour"), tool("gdaladdo"),
      tool("rio"), tool("tippecanoe"), tool("pmtiles"),
    ]));
    expect(plan.artifacts).toEqual([
      "/output/arrabida-lidar-dem.pmtiles",
      "/output/arrabida-lidar-slope.pmtiles",
      "/output/arrabida-lidar-contours.pmtiles",
      "/output/arrabida-satellite.pmtiles",
    ]);
  });

  it("binds every hosted map source to one exact acquired artifact", () => {
    const source = {
      kind: "VECTOR_PMTILES" as const,
      sourceId: "portugal-vector",
      sourceVersion: "2026-08-26",
      title: "Portugal vector",
      role: "VECTOR_BASEMAP" as const,
      coverage,
      minimumZoom: 0,
      maximumZoom: 16,
      defaultPriority: 1,
      attribution: { text: "Map", url: "https://example.test/attribution" },
      rights: {
        viewAllowed: true as const,
        offlineAllowed: true,
        analysisAllowed: true,
        redistributionAllowed: true,
        licenseUrl: "https://example.test/license",
        reviewedAt: "2026-08-27T12:00:00.000Z",
        basisSha256: "a".repeat(64),
      },
      archiveUrl: "https://rockdev.topomare.de/maps/portugal-vector.pmtiles",
      archiveSha256: "b".repeat(64),
      archiveByteSize: 1_024,
    };
    const manifest = {
      schemaVersion: 1,
      contract: "topomare.rockdev.geospatial-deployment.v1",
      publicMapOrigin: "https://rockdev.topomare.de",
      catalog: {
        schemaVersion: 1,
        contract: ROCKDEV_MAP_CATALOG_CONTRACT,
        catalogVersion: "arrabida-2026-08",
        generatedAt: "2026-08-27T12:00:00.000Z",
        sources: [source],
      },
      artifacts: [{
        sourceId: source.sourceId,
        acquisitionUrl: "https://artifacts.example.test/portugal-vector.pmtiles",
        fileName: "portugal-vector.pmtiles",
        sha256: source.archiveSha256,
        byteSize: source.archiveByteSize,
      }],
    };
    expect(RockdevGeospatialDeploymentManifestSchema.parse(manifest).artifacts).toHaveLength(1);
    expect(() => RockdevGeospatialDeploymentManifestSchema.parse({
      ...manifest,
      artifacts: [{ ...manifest.artifacts[0]!, sha256: "c".repeat(64) }],
    })).toThrow(/exact acquisition/u);
  });

  it("acquires immutable artifacts with bounded byte ranges and retries", async () => {
    const root = await mkdtemp(join(tmpdir(), "rockdev-map-publication-"));
    temporaryRoots.push(root);
    const bytes = Buffer.alloc(ACQUISITION_RANGE_BYTES + 137, 0x5a);
    const digest = createHash("sha256").update(bytes).digest("hex");
    const observedRanges: string[] = [];
    let terminated = false;
    vi.stubGlobal("fetch", async (_input: string | URL | Request, init?: RequestInit) => {
      const range = new Headers(init?.headers).get("range");
      if (range === null) throw new Error("range header missing");
      observedRanges.push(range);
      if (!terminated) {
        terminated = true;
        throw new TypeError("terminated");
      }
      const match = /^bytes=(\d+)-(\d+)$/u.exec(range);
      if (match === null) throw new Error("invalid range header");
      const start = Number(match[1]);
      const end = Number(match[2]);
      const body = new Uint8Array(bytes.subarray(start, end + 1));
      return new Response(body, {
        status: 206,
        headers: {
          "content-length": String(body.byteLength),
          "content-range": `bytes ${String(start)}-${String(end)}/${String(bytes.byteLength)}`,
        },
      });
    });
    const source = {
      kind: "VECTOR_PMTILES" as const,
      sourceId: "portugal-vector",
      sourceVersion: "2026-08-26",
      title: "Portugal vector",
      role: "VECTOR_BASEMAP" as const,
      coverage,
      minimumZoom: 0,
      maximumZoom: 16,
      defaultPriority: 1,
      attribution: { text: "Map", url: "https://example.test/attribution" },
      rights: {
        viewAllowed: true as const,
        offlineAllowed: true,
        analysisAllowed: true,
        redistributionAllowed: true,
        licenseUrl: "https://example.test/license",
        reviewedAt: "2026-08-27T12:00:00.000Z",
        basisSha256: "a".repeat(64),
      },
      archiveUrl: "https://rockdev.topomare.de/maps/portugal.pmtiles",
      archiveSha256: digest,
      archiveByteSize: bytes.byteLength,
    };
    const manifest = RockdevGeospatialDeploymentManifestSchema.parse({
      schemaVersion: 1,
      contract: "topomare.rockdev.geospatial-deployment.v1",
      publicMapOrigin: "https://rockdev.topomare.de",
      catalog: {
        schemaVersion: 1,
        contract: ROCKDEV_MAP_CATALOG_CONTRACT,
        catalogVersion: "arrabida-ranged-acquisition-test",
        generatedAt: "2026-08-27T12:00:00.000Z",
        sources: [source],
      },
      artifacts: [{
        sourceId: source.sourceId,
        acquisitionUrl: "https://acquisition.example.test/portugal.pmtiles",
        fileName: "portugal.pmtiles",
        sha256: digest,
        byteSize: bytes.byteLength,
      }],
    });

    await publishGeospatialMapData(manifest, root);

    expect(observedRanges).toEqual([
      `bytes=0-${String(ACQUISITION_RANGE_BYTES - 1)}`,
      `bytes=0-${String(ACQUISITION_RANGE_BYTES - 1)}`,
      `bytes=${String(ACQUISITION_RANGE_BYTES)}-${String(bytes.byteLength - 1)}`,
    ]);
    const published = await readFile(join(root, "portugal.pmtiles"));
    expect(published.byteLength).toBe(bytes.byteLength);
    expect(createHash("sha256").update(published).digest("hex")).toBe(digest);
  });

  it("combines deterministic terrain heuristics and compact CNN evidence", () => {
    expect(terrainHeuristic(patch()).score).toBeCloseTo(0.8);
    expect(compactCnnProbability(model, patch())).toBeCloseTo(0.5);
    const labels = Array.from({ length: 100 }, (_unused, index) => ({
      ...patch(),
      truth: index < 75,
    }));
    const run = buildDetectorRun({
      source: {
        schemaVersion: 1,
        contract: "topomare.rockdev.geospatial-source.v1",
        sourceReleaseId: "00000000-0000-4000-8000-000000000001",
        regionId: "arrabida",
        provider: "Reviewed provider",
        dataset: "Reviewed LiDAR release",
        mapCatalogVersion: "arrabida-2026-08",
        observedAt: "2026-08-27T12:00:00.000Z",
        inputs: [
          { kind: "AOI", fileName: "aoi.geojson", sha256: "d".repeat(64), byteSize: 10 },
          { kind: "LIDAR", fileName: "lidar.laz", sha256: "e".repeat(64), byteSize: 10 },
          { kind: "SATELLITE", fileName: "satellite.tif", sha256: "f".repeat(64), byteSize: 10 },
        ],
        artifacts: ["dem", "slope", "contours", "satellite"].map((name, index) => ({
          fileName: `${name}.pmtiles`,
          sha256: String(index + 1).repeat(64),
          byteSize: 10,
        })),
      },
      sourceSha256: "a".repeat(64),
      model,
      modelSha256: "b".repeat(64),
      labels: {
        schemaVersion: 1,
        contract: "topomare.rockdev.terrain-label-set.v1",
        labels,
      },
      labelSetSha256: "c".repeat(64),
      candidateSet: {
        schemaVersion: 1,
        contract: "topomare.rockdev.terrain-candidates.v1",
        mode: "AUTO_CREATE",
        generatedAt: "2026-08-27T13:00:00.000Z",
        thresholds: { heuristic: 0.5, model: 0.5, ensemble: 0.6 },
        candidates: [patch()],
      },
    });
    expect(run.validation).toEqual({ sampleSize: 100, truePositives: 75, precision: 0.75 });
    expect(run.candidates).toHaveLength(1);
    expect(run.manifestSha256).toMatch(/^[a-f0-9]{64}$/u);
  });
});
