import { readFile } from "node:fs/promises";
import {
  ROCKDEV_MAP_CATALOG_CONTRACT,
  RockdevMapCatalogSchema,
  RockdevMapCatalogV1Schema,
  type RockdevMapCatalog,
} from "@topomare/rockdev-contracts";
import { describe, expect, it } from "vitest";
import {
  analyticalTerrainSourceForPoints,
  isDisplayTerrainSource,
  terrainSourceForViewport,
} from "../src/terrain-selection.js";

const deployment = JSON.parse(await readFile(new URL(
  "../../../ops/geospatial/deployment-manifest.arrabida-v2.example.json",
  import.meta.url,
), "utf8"));
const catalog = RockdevMapCatalogSchema.parse(deployment.catalog);
const base = catalog.sources.find((source) => source.sourceId === "arrabida-base-dem")!;
const detail = catalog.sources.find((source) => source.sourceId === "arrabida-lidar-dem")!;
const renderCoverage: { type: "Polygon"; coordinates: [number, number][][] } = {
  type: "Polygon" as const,
  coordinates: [[
    [-9.2, 38.4], [-9.0, 38.4], [-9.0, 38.5],
    [-9.2, 38.5], [-9.2, 38.4],
  ]],
};
const catalogV3 = {
  ...catalog,
  schemaVersion: 3,
  contract: "topomare.rockdev.map-catalog.v3",
  sources: [...catalog.sources.map((source) => {
    if (source.sourceId === base.sourceId) {
      return { ...source, terrainPurpose: "BOTH", displayExaggeration: 1 };
    }
    if (source.sourceId === detail.sourceId) {
      return { ...source, terrainPurpose: "ANALYSIS" };
    }
    return source;
  }), {
    ...detail,
    sourceId: "arrabida-terrain-render",
    sourceVersion: "arrabida-terrain-render-v1",
    title: "Arrábida visualization terrain",
    coverage: renderCoverage,
    minimumZoom: 15,
    maximumZoom: 16,
    resolutionClass: "RENDER",
    nativeResolutionMetres: 2,
    terrainPurpose: "VISUALIZATION",
    displayExaggeration: 0.75,
    derivation: {
      algorithm: "GAUSSIAN_SIGMA2_RADIUS6_TERRARIUM_V1",
      sourceReleaseId: "arrabida-lidar-source-v1",
      sourceSha256: "1".repeat(64),
      receiptSha256: "2".repeat(64),
    },
  }],
} as unknown as RockdevMapCatalog;

describe("two-resolution terrain selection", () => {
  it("uses the 10 m base below zoom 15", () => {
    expect(terrainSourceForViewport(catalog, {
      west: -9.1, south: 38.4, east: -8.9, north: 38.5, zoom: 14.99,
    })?.sourceId).toBe("arrabida-base-dem");
  });

  it("never displays the 0.5 m analytical detail DEM for schema v2", () => {
    expect(terrainSourceForViewport(catalog, {
      west: -9.1, south: 38.4, east: -8.9, north: 38.5, zoom: 15,
    })?.sourceId).toBe("arrabida-base-dem");
    expect(terrainSourceForViewport(catalog, {
      west: -9.3, south: 38.4, east: -8.9, north: 38.5, zoom: 18,
    })?.sourceId).toBe("arrabida-base-dem");
  });

  it("enables a legacy catalog only when it explicitly declares a BASE source", () => {
    const vector = catalog.sources.find((source) => source.sourceId === "portugal-vector")!;
    const legacy = (terrain: typeof base | typeof detail) => RockdevMapCatalogV1Schema.parse({
      schemaVersion: 1,
      contract: ROCKDEV_MAP_CATALOG_CONTRACT,
      catalogVersion: "legacy-dual-terrain",
      generatedAt: "2026-08-29T00:00:00.000Z",
      sources: [vector, terrain],
    });
    const viewport = { west: -9.1, south: 38.4, east: -8.9, north: 38.5, zoom: 15 };
    expect(terrainSourceForViewport(legacy(base), viewport)?.sourceId).toBe("arrabida-base-dem");
    expect(terrainSourceForViewport(legacy(detail), viewport)).toBeUndefined();
  });

  it("uses visualization RENDER at zoom 15 only for a fully covered viewport", () => {
    expect(terrainSourceForViewport(catalogV3, {
      west: -9.18, south: 38.41, east: -9.02, north: 38.49, zoom: 15,
    })?.sourceId).toBe("arrabida-terrain-render");
    expect(terrainSourceForViewport(catalogV3, {
      west: -9.21, south: 38.41, east: -9.02, north: 38.49, zoom: 16,
    })?.sourceId).toBe("arrabida-base-dem");
    expect(terrainSourceForViewport(catalogV3, {
      west: -9.18, south: 38.41, east: -9.02, north: 38.49, zoom: 14.99,
    })?.sourceId).toBe("arrabida-base-dem");

    const withoutDisplayBase = {
      ...catalogV3,
      sources: catalogV3.sources.map((source) => source.sourceId === base.sourceId
        ? { ...source, terrainPurpose: "ANALYSIS" }
        : source),
    } as RockdevMapCatalog;
    expect(terrainSourceForViewport(withoutDisplayBase, {
      west: -9.21, south: 38.41, east: -9.02, north: 38.49, zoom: 16,
    })).toBeUndefined();
  });

  it("falls back for concave gaps or holes even when all viewport corners are covered", () => {
    const viewport = { west: -9.18, south: 38.41, east: -9.02, north: 38.49, zoom: 15 };
    const withCoverage = (coverage: typeof renderCoverage) => ({
      ...catalogV3,
      sources: catalogV3.sources.map((source) => source.sourceId === "arrabida-terrain-render"
        ? { ...source, coverage }
        : source),
    }) as RockdevMapCatalog;
    const concave: typeof renderCoverage = {
      type: "Polygon" as const,
      coordinates: [[
        [-9.2, 38.4], [-9.0, 38.4], [-9.0, 38.5],
        [-9.08, 38.5], [-9.08, 38.44], [-9.12, 38.44],
        [-9.12, 38.5], [-9.2, 38.5], [-9.2, 38.4],
      ]],
    };
    const withHole: typeof renderCoverage = {
      type: "Polygon" as const,
      coordinates: [renderCoverage.coordinates[0]!, [
        [-9.11, 38.44], [-9.09, 38.44], [-9.09, 38.46],
        [-9.11, 38.46], [-9.11, 38.44],
      ]],
    };

    expect(terrainSourceForViewport(withCoverage(concave), viewport)?.sourceId)
      .toBe("arrabida-base-dem");
    expect(terrainSourceForViewport(withCoverage(withHole), viewport)?.sourceId)
      .toBe("arrabida-base-dem");
  });

  it("keeps DETAIL available for analysis but rejects it at the display invariant", () => {
    const analytical = analyticalTerrainSourceForPoints(catalogV3, [[-9.1, 38.45]]);
    expect(analytical?.sourceId).toBe("arrabida-lidar-dem");
    expect(isDisplayTerrainSource(analytical)).toBe(false);
    expect(isDisplayTerrainSource(terrainSourceForViewport(catalogV3, {
      west: -9.18, south: 38.41, east: -9.02, north: 38.49, zoom: 15,
    }))).toBe(true);
  });
});
