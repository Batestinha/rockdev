import { readFile } from "node:fs/promises";
import {
  ROCKDEV_MAP_CATALOG_CONTRACT,
  RockdevMapCatalogSchema,
  RockdevMapCatalogV1Schema,
} from "@topomare/rockdev-contracts";
import { describe, expect, it } from "vitest";
import { terrainSourceForViewport } from "../src/terrain-selection.js";

const deployment = JSON.parse(await readFile(new URL(
  "../../../ops/geospatial/deployment-manifest.arrabida-v2.example.json",
  import.meta.url,
), "utf8"));
const catalog = RockdevMapCatalogSchema.parse(deployment.catalog);

describe("two-resolution terrain selection", () => {
  it("uses the 10 m base below zoom 15", () => {
    expect(terrainSourceForViewport(catalog, {
      west: -9.1, south: 38.4, east: -8.9, north: 38.5, zoom: 14.99,
    })?.sourceId).toBe("arrabida-base-dem");
  });

  it("uses 0.5 m detail only when every viewport corner is covered", () => {
    expect(terrainSourceForViewport(catalog, {
      west: -9.1, south: 38.4, east: -8.9, north: 38.5, zoom: 15,
    })?.sourceId).toBe("arrabida-lidar-dem");
    expect(terrainSourceForViewport(catalog, {
      west: -9.3, south: 38.4, east: -8.9, north: 38.5, zoom: 18,
    })?.sourceId).toBe("arrabida-base-dem");
  });

  it("enables a legacy catalog only when it explicitly declares a BASE source", () => {
    const vector = catalog.sources.find((source) => source.sourceId === "portugal-vector")!;
    const base = catalog.sources.find((source) => source.sourceId === "arrabida-base-dem")!;
    const detail = catalog.sources.find((source) => source.sourceId === "arrabida-lidar-dem")!;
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
});
