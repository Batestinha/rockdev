import type {
  RockdevGeoJsonArea,
  RockdevMapCatalogV1,
  RockdevMapCatalogV2,
} from "@topomare/rockdev-contracts";
import { describe, expect, it } from "vitest";
import { ROCKDEV_MAP_CATALOG_CONTRACT } from "@topomare/rockdev-contracts";
import {
  compositeOnlineZoomRange,
  imageryAvailabilityNotice,
  mapLibreRasterSource,
  mapSourceCoversPoint,
  mapStyleSources,
  retainOrSelectBaseSource,
  selectDefaultBaseSource,
} from "../src/map-catalog-api.js";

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

  it("uses vector for an initial online load outside satellite coverage", () => {
    expect(selectDefaultBaseSource(catalog(), true, [-7, 40])?.sourceId).toBe("vector");
  });

  it("retains an explicit imagery choice across connectivity and viewport changes", () => {
    const fixture = catalog();
    expect(retainOrSelectBaseSource(fixture, "satellite", true)).toBe("satellite");
    expect(retainOrSelectBaseSource(fixture, "satellite", false)).toBe("satellite");
    expect(imageryAvailabilityNotice(fixture.sources[1], {
      west: -7.1, south: 39.9, east: -6.9, north: 40.1, zoom: 12,
    })).toBe("Ortofotos are unavailable at this position. Vector remains off.");
    expect(imageryAvailabilityNotice(fixture.sources[1], {
      west: -9.1, south: 38.4, east: -8.9, north: 38.6, zoom: 7.9,
    })).toBe("Ortofotos are available from zoom 8. Vector remains off.");
    expect(imageryAvailabilityNotice(fixture.sources[1], {
      west: -9.1, south: 38.4, east: -8.9, north: 38.6, zoom: 11,
    }, 14)).toBe("Ortofotos are available from zoom 14. Vector remains off.");
    expect(imageryAvailabilityNotice(fixture.sources[1], {
      west: -9.1, south: 38.4, east: -8.9, north: 38.6, zoom: 15,
    }, 14, { west: -9.2, south: 38.3, east: -9.15, north: 38.7 }))
      .toBe("Ortofotos are unavailable at this position. Vector remains off.");
  });

  it("uses hosted composite PMTiles coverage without adding Vector underneath", () => {
    const vector = catalog().sources[0]!;
    if (vector.kind !== "VECTOR_PMTILES") throw new Error("expected vector fixture");
    const fixture: RockdevMapCatalogV2 = {
      schemaVersion: 2,
      contract: "topomare.rockdev.map-catalog.v2",
      catalogVersion: "composite-v2",
      generatedAt: "2026-08-29T00:00:00.000Z",
      areas: { park: coverage, land: coverage, acquisition: coverage, terrainSupport: coverage },
      sources: [{ ...vector, role: "VECTOR_BASEMAP" }, {
        kind: "COMPOSITE_IMAGERY",
        sourceId: "ortofotos-2025",
        sourceVersion: "webp95-v1",
        title: "Ortofotos 2025",
        role: "IMAGERY_BASEMAP",
        coverage,
        minimumZoom: 8,
        maximumZoom: 19,
        defaultPriority: 100,
        attribution: { text: "DGT", url: "https://example.test/dgt" },
        rights,
        archiveUrl: "https://example.test/ortofotos.pmtiles",
        archiveSha256: "d".repeat(64),
        archiveByteSize: 4_096,
        tileSize: 256,
        format: "WEBP",
        online: {
          kind: "WMS_RASTER",
          coverage: {
            type: "Polygon",
            coordinates: [[[-10, 36], [-6, 36], [-6, 43], [-10, 43], [-10, 36]]],
          },
          minimumZoom: 0,
          maximumZoom: 19,
          baseUrl: "https://example.test/wms",
          version: "1.1.1",
          spatialReference: "EPSG:3857",
          layers: "imagery",
          styles: "",
          format: "image/jpeg",
          tileSize: 256,
        },
      }, {
        kind: "RASTER_DEM_PMTILES",
        sourceId: "base-dem",
        sourceVersion: "1",
        title: "Base terrain",
        role: "LIDAR_DEM",
        coverage,
        minimumZoom: 8,
        maximumZoom: 14,
        defaultPriority: 1,
        attribution: { text: "DGT", url: "https://example.test/dgt" },
        rights,
        archiveUrl: "https://example.test/base-dem.pmtiles",
        archiveSha256: "e".repeat(64),
        archiveByteSize: 4_096,
        encoding: "terrarium",
        tileSize: 256,
        verticalDatum: "CASCAIS_HEIGHT",
        resolutionClass: "BASE",
        nativeResolutionMetres: 10,
      }],
    };
    expect(selectDefaultBaseSource(fixture, true, [-7, 40])?.sourceId).toBe("vector");
    expect(mapSourceCoversPoint(fixture.sources[1]!, [-7, 40], "OFFLINE")).toBe(false);
    expect(mapSourceCoversPoint(fixture.sources[1]!, [-7, 40], "ONLINE")).toBe(false);
    expect(selectDefaultBaseSource(fixture, true, [-8.98, 38.5])?.sourceId)
      .toBe("ortofotos-2025");
    expect(selectDefaultBaseSource(fixture, false, [-8.98, 38.5])?.sourceId).toBe("vector");
    const imagery = fixture.sources[1]!;
    if (imagery.kind !== "COMPOSITE_IMAGERY") throw new Error("expected imagery fixture");
    expect(compositeOnlineZoomRange(imagery)).toEqual({ minimumZoom: 8, maximumZoom: 19 });
    expect(mapStyleSources(fixture, imagery.sourceId, [], false).map((source) => source.sourceId))
      .toEqual(["ortofotos-2025"]);
    expect(mapStyleSources(fixture, imagery.sourceId, [], false)
      .map((source) => source.attribution.text)).toEqual(["DGT"]);
    const styleSource = mapLibreRasterSource(imagery);
    expect(styleSource).toEqual({
      type: "raster",
      url: "pmtiles://https://example.test/ortofotos.pmtiles",
      tileSize: 256,
      minzoom: 8,
      maxzoom: 19,
    });
    expect(JSON.stringify(styleSource)).not.toContain("GetMap");
    expect(JSON.stringify(styleSource)).not.toContain("example.test/wms");
  });
});
