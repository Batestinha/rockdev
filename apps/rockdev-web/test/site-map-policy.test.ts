import { describe, expect, it } from "vitest";
import {
  detectorSelectionNeedsCenter,
  mapSelectionVisibilityOperations,
  siteMapContainerClassName,
  siteMapStyleIdentity,
  terrainConfigurationNeedsApply,
} from "../src/site-map-policy.js";
import type { RockdevMapCatalog } from "@topomare/rockdev-contracts";

describe("MapLibre container ownership", () => {
  it("retains both React and MapLibre containment classes through interaction toggles", () => {
    const modes = [false, true, false, true, true, false];
    const classes = modes.map(siteMapContainerClassName);

    for (const className of classes) {
      expect(className.split(" ")).toEqual(expect.arrayContaining([
        "maplibregl-map",
        "site-map",
      ]));
    }
    expect(classes[1]).toContain("site-map--picking");
    expect(classes[2]).not.toContain("site-map--picking");
  });

  it("does not include interaction, terrain, or selection modes in the reconstruction key", () => {
    const identity = siteMapStyleIdentity("catalog-v2");
    const interactionModes = [
      { marker: false, coordinate: false, pack: false, terrain: "NONE", enabled3d: false },
      { marker: true, coordinate: false, pack: false, terrain: "NONE", enabled3d: false },
      { marker: false, coordinate: true, pack: false, terrain: "ELEVATION", enabled3d: true },
      { marker: false, coordinate: false, pack: true, terrain: "PROFILE", enabled3d: false },
    ];
    expect(interactionModes.map(() =>
      siteMapStyleIdentity("catalog-v2")))
      .toEqual(interactionModes.map(() => identity));
    expect(siteMapStyleIdentity("catalog-v2")).toBe(identity);
    expect(siteMapStyleIdentity("catalog-v3")).not.toBe(identity);
  });

  it("hides every base before showing one namespaced stack", () => {
    const catalog = {
      sources: [
        { sourceId: "vector", role: "VECTOR_BASEMAP", kind: "VECTOR_PMTILES", vectorSchema: "PROTOMAPS" },
        { sourceId: "ortofotos", role: "IMAGERY_BASEMAP", kind: "COMPOSITE_IMAGERY" },
        { sourceId: "trails", role: "TRAIL_OVERLAY", kind: "VECTOR_TRAILS_PMTILES" },
      ],
    } as unknown as RockdevMapCatalog;
    const operations = mapSelectionVisibilityOperations(catalog, "ortofotos", ["trails"]);
    const firstVisibleBase = operations.findIndex((operation) =>
      operation.layerId.startsWith("rockdev-base:") && operation.visibility === "visible");
    expect(firstVisibleBase).toBeGreaterThan(0);
    expect(operations.slice(0, firstVisibleBase).filter((operation) =>
      operation.layerId.startsWith("rockdev-base:")).every((operation) =>
      operation.visibility === "none")).toBe(true);
    expect(operations.filter((operation) =>
      operation.layerId.startsWith("rockdev-base:vector:") && operation.visibility === "visible"))
      .toHaveLength(0);
    expect(operations.filter((operation) =>
      operation.layerId.startsWith("rockdev-base:ortofotos:") && operation.visibility === "visible"))
      .toHaveLength(2);
    expect(operations.filter((operation) =>
      operation.layerId.startsWith("rockdev-overlay:trails:") && operation.visibility === "visible"))
      .toHaveLength(3);
  });

  it("centers once for a selected detector candidate across viewport refreshes", () => {
    expect(detectorSelectionNeedsCenter(undefined, "candidate-a")).toBe(true);
    expect(detectorSelectionNeedsCenter("candidate-a", "candidate-a")).toBe(false);
    expect(detectorSelectionNeedsCenter("candidate-a", "candidate-b")).toBe(true);
    expect(detectorSelectionNeedsCenter(undefined, undefined)).toBe(false);
  });

  it("does not recreate an unchanged terrain configuration after moveend", () => {
    expect(terrainConfigurationNeedsApply(
      { source: "terrain-arrabida", exaggeration: 1 },
      "terrain-arrabida",
    )).toBe(false);
    expect(terrainConfigurationNeedsApply(null, "terrain-arrabida")).toBe(true);
    expect(terrainConfigurationNeedsApply(
      { source: "terrain-sintra", exaggeration: 1 },
      "terrain-arrabida",
    )).toBe(true);
    expect(terrainConfigurationNeedsApply(
      { source: "terrain-arrabida", exaggeration: 2 },
      "terrain-arrabida",
    )).toBe(true);
    expect(terrainConfigurationNeedsApply(
      { source: "terrain-arrabida", exaggeration: 1 },
      undefined,
    )).toBe(true);
    expect(terrainConfigurationNeedsApply(null, undefined)).toBe(false);
  });
});
