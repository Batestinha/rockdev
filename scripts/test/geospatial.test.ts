import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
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
import { RockdevGeospatialDeploymentManifestSchema } from "../publish-geospatial-map-data.js";
import {
  geospatialCommandPlan,
  RockdevGeospatialBuildManifestSchema,
} from "../build-geospatial-artifacts.js";
import { assembleMapCatalog } from "../assemble-map-catalog.js";
import {
  GeospatialUpstreamValidationManifestSchema,
  validateGeospatialUpstreams,
} from "../validate-geospatial-upstreams.js";

const coverage = {
  type: "Polygon" as const,
  coordinates: [[
    [-9.2, 38.3] as [number, number], [-8.7, 38.3] as [number, number],
    [-8.7, 38.7] as [number, number], [-9.2, 38.7] as [number, number],
    [-9.2, 38.3] as [number, number],
  ]],
};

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
  it("keeps the documented build and deployment manifests schema-valid", async () => {
    const build = JSON.parse(await readFile(new URL(
      "../../ops/geospatial/build-manifest.example.json",
      import.meta.url,
    ), "utf8"));
    const deployment = JSON.parse(await readFile(new URL(
      "../../ops/geospatial/deployment-manifest.example.json",
      import.meta.url,
    ), "utf8"));
    expect(RockdevGeospatialBuildManifestSchema.parse(build).regionId).toBe("arrabida");
    expect(RockdevGeospatialDeploymentManifestSchema.parse(deployment).catalog.sources).toHaveLength(5);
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
