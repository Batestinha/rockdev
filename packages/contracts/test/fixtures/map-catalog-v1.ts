import { ROCKDEV_MAP_CATALOG_CONTRACT } from "../../src/index.js";

export const coverage = {
  type: "Polygon" as const,
  coordinates: [[[-9, 38], [-8, 38], [-8, 39], [-9, 38]]],
};
export const rights = {
  viewAllowed: true as const,
  offlineAllowed: true,
  analysisAllowed: true,
  redistributionAllowed: true,
  licenseUrl: "https://example.test/license",
  reviewedAt: "2026-08-27T12:00:00.000Z",
  basisSha256: "a".repeat(64),
};

export function catalog() {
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
