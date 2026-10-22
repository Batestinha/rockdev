import { readFile } from "node:fs/promises";
import {
  RockdevMapCatalogV4Schema,
  type RockdevMapCatalog,
} from "@topomare/rockdev-contracts";
import { describe, expect, it } from "vitest";
import {
  analyticalTerrainSourceForPoints,
  isDisplayTerrainSource,
  terrainSourceForViewport,
} from "../src/terrain-selection.js";

const deployment = JSON.parse(await readFile(new URL(
  "../../../scripts/tests/discovery-geospatial-fixture.json",
  import.meta.url,
), "utf8"));
const catalog = RockdevMapCatalogV4Schema.parse(deployment.catalog);
const base = catalog.sources.find((source) => source.sourceId === "arrabida-base-dem")!;
const detail = catalog.sources.find((source) => source.sourceId === "arrabida-lidar-dem")!;
const renderCoverage: { type: "Polygon"; coordinates: [number, number][][] } = {
  type: "Polygon" as const,
  coordinates: [[
    [-9.2, 38.4], [-9.0, 38.4], [-9.0, 38.5],
    [-9.2, 38.5], [-9.2, 38.4],
  ]],
};
const fixtureCatalog = {
  ...catalog,
  sources: [...catalog.sources.filter(source => source.sourceId !== "arrabida-terrain-render").map((source) => {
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
    sourceVersion: "arrabida-terrain-render-v2",
    title: "Arrábida visualization terrain",
    coverage: renderCoverage,
    minimumZoom: 15,
    maximumZoom: 16,
    resolutionClass: "RENDER",
    nativeResolutionMetres: 2,
    terrainPurpose: "VISUALIZATION",
    displayExaggeration: 1,
    derivation: {
      algorithm: "BILATERAL_SIGMA1_RANGE1_5_RADIUS3_TERRARIUM_V2",
      sourceReleaseId: "arrabida-lidar-source-v1",
      sourceSha256: "1".repeat(64),
      receiptSha256: "2".repeat(64),
    },
  }],
} as unknown as RockdevMapCatalog;

describe.each([4,5,6])("two-resolution terrain selection with catalog v%s", (schemaVersion) => {
  const currentCatalog={...fixtureCatalog,schemaVersion} as RockdevMapCatalog;
  it('renders the national flat hillshade at overview zooms without relaxing terrain/analysis guards',()=>{
    const source={...currentCatalog.sources.find(source=>source.sourceId==='arrabida-terrain-render')!,
      sourceId:'dgt-mainland-topographic-terrain',minimumZoom:0,maximumZoom:14,nativeResolutionMetres:10};
    const national={...currentCatalog,sources:[source]} as RockdevMapCatalog;
    const box={west:-9.18,south:38.41,east:-9.02,north:38.49};
    for(const zoom of [0,8,11,13,14,17]){
      expect(terrainSourceForViewport(national,{...box,zoom},'HILLSHADE')?.sourceId).toBe(source.sourceId);
      if(zoom<15)expect(terrainSourceForViewport(national,{...box,zoom})).toBeUndefined();
    }
    expect(analyticalTerrainSourceForPoints(national,[[-9.1,38.45]])).toBeUndefined();
    expect(terrainSourceForViewport(national,{...box,west:-9.3,zoom:8},'HILLSHADE')?.sourceId).toBe(source.sourceId);
    expect(terrainSourceForViewport(national,{west:-20,east:-19,south:32,north:33,zoom:8},'HILLSHADE')).toBeUndefined();
    expect(terrainSourceForViewport(national,{west:-10,east:-5,south:35,north:43,zoom:7},'HILLSHADE')?.sourceId).toBe(source.sourceId);
    const analytical={...national,sources:[{...source,terrainPurpose:'ANALYSIS'}]} as RockdevMapCatalog;
    expect(terrainSourceForViewport(analytical,{...box,zoom:8},'HILLSHADE')).toBeUndefined();
  });

  it("uses the 10 m base below zoom 15", () => {
    expect(terrainSourceForViewport(currentCatalog, {
      west: -9.1, south: 38.4, east: -8.9, north: 38.5, zoom: 14.99,
    })?.sourceId).toBe("arrabida-base-dem");
  });

  it("never displays the 0.5 m analytical detail DEM", () => {
    expect(terrainSourceForViewport(currentCatalog, {
      west: -9.1, south: 38.4, east: -8.9, north: 38.5, zoom: 15,
    })?.sourceId).toBe("arrabida-base-dem");
    expect(terrainSourceForViewport(currentCatalog, {
      west: -9.25, south: 38.4, east: -8.9, north: 38.5, zoom: 18,
    })?.sourceId).toBe("arrabida-base-dem");
    expect(terrainSourceForViewport(currentCatalog, {
      west: -9.3, south: 38.4, east: -8.9, north: 38.5, zoom: 18,
    })).toBeUndefined();
  });

  it("rejects retired catalog formats at the terrain entry point", () => {
    const viewport = { west: -9.1, south: 38.4, east: -8.9, north: 38.5, zoom: 15 };
    for(const schemaVersion of [1,2,3]) {
      const retired={...catalog,schemaVersion} as unknown as RockdevMapCatalog;
      expect(terrainSourceForViewport(retired, viewport)).toBeUndefined();
      expect(analyticalTerrainSourceForPoints(retired,[[-9.1,38.45]])).toBeUndefined();
    }
  });

  it("uses visualization RENDER at zoom 15 only for a fully covered viewport", () => {
    expect(terrainSourceForViewport(currentCatalog, {
      west: -9.18, south: 38.41, east: -9.02, north: 38.49, zoom: 15,
    })?.sourceId).toBe("arrabida-terrain-render");
    expect(terrainSourceForViewport(currentCatalog, {
      west: -9.21, south: 38.41, east: -9.02, north: 38.49, zoom: 16,
    })?.sourceId).toBe("arrabida-base-dem");
    expect(terrainSourceForViewport(currentCatalog, {
      west: -9.18, south: 38.41, east: -9.02, north: 38.49, zoom: 14.99,
    })?.sourceId).toBe("arrabida-base-dem");

    const withoutDisplayBase = {
      ...currentCatalog,
      sources: currentCatalog.sources.map((source) => source.sourceId === base.sourceId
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
      ...currentCatalog,
      sources: currentCatalog.sources.map((source) => source.sourceId === "arrabida-terrain-render"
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
    const analytical = analyticalTerrainSourceForPoints(currentCatalog, [[-9.1, 38.45]]);
    expect(analytical?.sourceId).toBe("arrabida-lidar-dem");
    expect(isDisplayTerrainSource(analytical)).toBe(false);
    expect(isDisplayTerrainSource(terrainSourceForViewport(currentCatalog, {
      west: -9.18, south: 38.41, east: -9.02, north: 38.49, zoom: 15,
    }))).toBe(true);
  });
});
