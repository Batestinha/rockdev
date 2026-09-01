import { describe, expect, it } from "vitest";
import {
  ROCKDEV_DETECTOR_RUN_CONTRACT,
  ROCKDEV_MAP_CATALOG_CONTRACT,
  RockdevDetectorRunImportV1Schema,
  RockdevMapCatalogV1Schema,
} from "../src/index.js";

const coverage = {
  type: "Polygon" as const,
  coordinates: [[[-9, 38], [-8, 38], [-8, 39], [-9, 38]]],
};
const rights = {
  viewAllowed: true as const,
  offlineAllowed: true,
  analysisAllowed: true,
  redistributionAllowed: true,
  licenseUrl: "https://example.test/license",
  reviewedAt: "2026-08-27T12:00:00.000Z",
  basisSha256: "a".repeat(64),
};

function catalog() {
  return {
    schemaVersion: 1 as const,
    contract: ROCKDEV_MAP_CATALOG_CONTRACT,
    catalogVersion: "arrabida-2026-08",
    generatedAt: "2026-08-27T12:00:00.000Z",
    sources: [{
      kind: "VECTOR_PMTILES" as const,
      sourceId: "portugal-vector",
      sourceVersion: "2026-08-26",
      title: "Portugal vector map",
      role: "VECTOR_BASEMAP" as const,
      coverage,
      minimumZoom: 0,
      maximumZoom: 16,
      defaultPriority: 1,
      attribution: { text: "OpenStreetMap", url: "https://www.openstreetmap.org/copyright" },
      rights,
      archiveUrl: "https://rockdev.example/maps/portugal.pmtiles",
      archiveSha256: "b".repeat(64),
      archiveByteSize: 1_024,
    }],
  };
}

describe("RockDev map catalog", () => {
  it("accepts strict, rights-bound hosted map sources", () => {
    expect(RockdevMapCatalogV1Schema.parse(catalog()).sources).toHaveLength(1);
  });

  it("accepts paired legacy terrain resolution metadata and rejects partial metadata", () => {
    const terrain = {
      kind: "RASTER_DEM_PMTILES",
      sourceId: "regional-dem",
      sourceVersion: "1",
      title: "Regional terrain",
      role: "LIDAR_DEM",
      coverage,
      minimumZoom: 8,
      maximumZoom: 14,
      defaultPriority: 10,
      attribution: { text: "DGT", url: "https://example.test/dgt" },
      rights,
      archiveUrl: "https://rockdev.example/maps/regional-dem.pmtiles",
      archiveSha256: "c".repeat(64),
      archiveByteSize: 2_048,
      encoding: "terrarium",
      tileSize: 256,
      verticalDatum: "CASCAIS_HEIGHT",
      resolutionClass: "BASE",
      nativeResolutionMetres: 10,
    };
    expect(RockdevMapCatalogV1Schema.parse({
      ...catalog(), sources: [...catalog().sources, terrain],
    }).sources).toHaveLength(2);
    const { nativeResolutionMetres: _omitted, ...partial } = terrain;
    expect(() => RockdevMapCatalogV1Schema.parse({
      ...catalog(), sources: [...catalog().sources, partial],
    })).toThrow(/supplied together/u);
  });

  it("rejects duplicate sources and offline public services", () => {
    const duplicate = catalog();
    duplicate.sources.push({ ...duplicate.sources[0]! });
    expect(() => RockdevMapCatalogV1Schema.parse(duplicate)).toThrow();

    const wms = {
      ...catalog(),
      sources: [catalog().sources[0]!, {
        kind: "WMS_RASTER",
        sourceId: "satellite",
        sourceVersion: "2023",
        title: "Satellite",
        role: "SATELLITE_BASEMAP",
        coverage,
        minimumZoom: 8,
        maximumZoom: 19,
        defaultPriority: 100,
        attribution: { text: "Provider", url: "https://example.test" },
        rights,
        baseUrl: "https://example.test/wms",
        version: "1.1.1",
        spatialReference: "EPSG:3857",
        layers: "imagery",
        styles: "",
        format: "image/jpeg",
        tileSize: 256,
      }],
    };
    expect(() => RockdevMapCatalogV1Schema.parse(wms)).toThrow();
  });
});

describe("RockDev detector runs", () => {
  it("keeps auto creation behind the configured precision gate", () => {
    const input = {
      schemaVersion: 1 as const,
      contract: ROCKDEV_DETECTOR_RUN_CONTRACT,
      runId: "00000000-0000-4000-8000-000000000001",
      mode: "AUTO_CREATE" as const,
      regionId: "arrabida",
      sourceReleaseId: "00000000-0000-4000-8000-000000000002",
      sourceProvider: "Direção-Geral do Território",
      sourceDataset: "LiDAR Portugal Continental 2024–2025",
      sourceManifestSha256: "f".repeat(64),
      mapCatalogVersion: "arrabida-2026-08",
      modelVersion: "arrabida-cnn-v1",
      modelSha256: "c".repeat(64),
      labelSetSha256: "d".repeat(64),
      generatedAt: "2026-08-27T12:00:00.000Z",
      validation: { sampleSize: 100, truePositives: 75, precision: 0.75 },
      thresholds: { heuristic: 0.7, model: 0.7, ensemble: 0.75 },
      candidates: [],
      manifestSha256: "e".repeat(64),
    };
    expect(RockdevDetectorRunImportV1Schema.parse(input).mode).toBe("AUTO_CREATE");
    expect(() => RockdevDetectorRunImportV1Schema.parse({
      ...input,
      validation: { sampleSize: 100, truePositives: 74, precision: 0.74 },
    })).toThrow();
  });
});
