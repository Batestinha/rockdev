import type { RockdevMapCatalog } from "@topomare/rockdev-contracts";
import { describe, expect, it } from "vitest";
import { catalogStyle } from "../src/SiteMap.js";

describe("resident MapLibre basemap stacks", () => {
  it("loads both sources but exposes only the selected namespaced basemap", () => {
    const catalog = {
      catalogVersion: "catalog-v3",
      sources: [
        {
          sourceId: "vector",
          sourceVersion: "vector-v1",
          role: "VECTOR_BASEMAP",
          kind: "VECTOR_PMTILES",
          vectorSchema: "PROTOMAPS",
          archiveUrl: "https://example.test/vector.pmtiles",
        },
        {
          sourceId: "ortofotos",
          sourceVersion: "imagery-v2",
          role: "IMAGERY_BASEMAP",
          kind: "COMPOSITE_IMAGERY",
          archiveUrl: "https://example.test/imagery.pmtiles",
          minimumZoom: 8,
          maximumZoom: 19,
          tileSize: 256,
          coverage: {
            type: "Polygon",
            coordinates: [[
              [-9.25, 38.4], [-8.85, 38.4], [-8.85, 38.65],
              [-9.25, 38.65], [-9.25, 38.4],
            ]],
          },
        },
      ],
    } as unknown as RockdevMapCatalog;
    const style = catalogStyle(catalog, "ortofotos", [], false, true);
    expect(Object.keys(style.sources)).toEqual([
      "rockdev-map-vector",
      "rockdev-map-ortofotos",
      "rockdev-base-mask:ortofotos",
    ]);
    const bases = style.layers.filter((layer) => layer.id.startsWith("rockdev-base:"));
    expect(bases.filter((layer) => layer.id.startsWith("rockdev-base:vector:"))
      .every((layer) => layer.layout?.visibility === "none")).toBe(true);
    expect(bases.filter((layer) => layer.id.startsWith("rockdev-base:ortofotos:")))
      .toEqual([
        expect.objectContaining({ id: "rockdev-base:ortofotos:raster",
          layout: { visibility: "visible" } }),
        expect.objectContaining({ id: "rockdev-base:ortofotos:coverage-mask",
          layout: { visibility: "visible" } }),
      ]);
  });
});
