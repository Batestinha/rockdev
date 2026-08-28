import type { RockdevGeoJsonArea, RockdevMapCatalogV1 } from "@topomare/rockdev-contracts";
import { describe, expect, it } from "vitest";
import { ROCKDEV_MAP_CATALOG_CONTRACT } from "@topomare/rockdev-contracts";
import { mapSourceCoversPoint, selectDefaultBaseSource } from "../src/map-catalog-api.js";

const coverage: RockdevGeoJsonArea = {
  type: "Polygon",
  coordinates: [[
    [-9.2, 38.3], [-8.7, 38.3], [-8.7, 38.7], [-9.2, 38.7], [-9.2, 38.3],
  ]],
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

function catalog(): RockdevMapCatalogV1 {
  return {
    schemaVersion: 1,
    contract: ROCKDEV_MAP_CATALOG_CONTRACT,
    catalogVersion: "arrabida-2026-08",
    generatedAt: "2026-08-27T12:00:00.000Z",
    sources: [{
      kind: "VECTOR_PMTILES",
      sourceId: "vector",
      sourceVersion: "1",
      title: "Vector",
      role: "VECTOR_BASEMAP",
      coverage,
      minimumZoom: 0,
      maximumZoom: 16,
      defaultPriority: 1,
      attribution: { text: "Vector", url: "https://example.test/vector" },
      rights,
      archiveUrl: "https://example.test/vector.pmtiles",
      archiveSha256: "b".repeat(64),
      archiveByteSize: 1_024,
    }, {
      kind: "RASTER_PMTILES",
      sourceId: "satellite",
      sourceVersion: "1",
      title: "Satellite",
      role: "SATELLITE_BASEMAP",
      coverage,
      minimumZoom: 8,
      maximumZoom: 19,
      defaultPriority: 100,
      attribution: { text: "Satellite", url: "https://example.test/satellite" },
      rights,
      archiveUrl: "https://example.test/satellite.pmtiles",
      archiveSha256: "c".repeat(64),
      archiveByteSize: 2_048,
      tileSize: 256,
    }],
  };
}

describe("provider-neutral map catalog selection", () => {
  it("uses satellite first inside its coverage and vector for offline fallback", () => {
    const fixture = catalog();
    expect(mapSourceCoversPoint(fixture.sources[1]!, [-8.98, 38.5])).toBe(true);
    expect(selectDefaultBaseSource(fixture, true)?.sourceId).toBe("satellite");
    expect(selectDefaultBaseSource(fixture, false)?.sourceId).toBe("vector");
  });

  it("falls back to vector outside satellite coverage", () => {
    expect(selectDefaultBaseSource(catalog(), true, [-7, 40])?.sourceId).toBe("vector");
  });
});
