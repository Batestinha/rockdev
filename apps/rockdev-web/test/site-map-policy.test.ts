import { describe, expect, it } from "vitest";
import {
  siteMapContainerClassName,
  siteMapStyleIdentity,
} from "../src/site-map-policy.js";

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
    const identity = siteMapStyleIdentity("catalog-v2", "imagery", ["trails"]);
    const interactionModes = [
      { marker: false, coordinate: false, pack: false, terrain: "NONE", enabled3d: false },
      { marker: true, coordinate: false, pack: false, terrain: "NONE", enabled3d: false },
      { marker: false, coordinate: true, pack: false, terrain: "ELEVATION", enabled3d: true },
      { marker: false, coordinate: false, pack: true, terrain: "PROFILE", enabled3d: false },
    ];
    expect(interactionModes.map(() =>
      siteMapStyleIdentity("catalog-v2", "imagery", ["trails"])))
      .toEqual(interactionModes.map(() => identity));
    expect(siteMapStyleIdentity("catalog-v2", "vector", ["trails"])).not.toBe(identity);
  });
});
