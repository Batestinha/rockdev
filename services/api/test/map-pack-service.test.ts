import { describe, expect, it } from "vitest";
import { estimateMapPackTiles } from "../src/rockdev/map-pack-service.js";

describe("portable imagery map-pack zoom inventory", () => {
  it("includes every zoom from 8 through the requested maximum", () => {
    const bounds = { west: -9.05, south: 38.45, east: -8.95, north: 38.55 };
    const through13 = estimateMapPackTiles(bounds, 13);
    const through14 = estimateMapPackTiles(bounds, 14);
    expect(through13).toBeGreaterThan(0);
    expect(through14).toBeGreaterThan(through13);
  });

  it("retains the historical z14 inventory calculation for immutable v1 packs", () => {
    const bounds = { west: -9.05, south: 38.45, east: -8.95, north: 38.55 };
    expect(estimateMapPackTiles(bounds, 19, 14)).toBeLessThan(
      estimateMapPackTiles(bounds, 19, 8),
    );
  });
});
