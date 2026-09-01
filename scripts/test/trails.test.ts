import { describe, expect, it } from "vitest";
import {
  clipLineToArea,
  deriveTrailAccessClass,
  normalizePhysicalTrail,
} from "../build-trail-artifacts.js";

const area = {
  type: "Polygon" as const,
  coordinates: [[
    [-9, 38.4] as [number, number], [-8.9, 38.4] as [number, number],
    [-8.9, 38.6] as [number, number], [-9, 38.6] as [number, number],
    [-9, 38.4] as [number, number],
  ]],
};

describe("physical Arrábida trail extraction", () => {
  it("keeps path geometry and rejects paved roads and route-like non-trails", () => {
    expect(normalizePhysicalTrail({ "@id": "way/12", highway: "path" })).toMatchObject({
      osmWayId: "12", trailClass: "PATH", accessClass: "UNKNOWN",
    });
    expect(normalizePhysicalTrail({ "@id": 15, highway: "track" })).toMatchObject({
      osmWayId: "15", trailClass: "TRACK", accessClass: "UNKNOWN",
    });
    expect(normalizePhysicalTrail({ "@id": "way/13", highway: "service", surface: "asphalt" }))
      .toBeUndefined();
    expect(normalizePhysicalTrail({ "@id": "relation/14", route: "hiking" })).toBeUndefined();
  });

  it("uses foot access before generic access", () => {
    expect(deriveTrailAccessClass({ foot: "yes", access: "private" })).toBe("ALLOWED");
    expect(deriveTrailAccessClass({ access: "private" })).toBe("PRIVATE");
  });

  it("clips line segments to the exact land polygon boundary", () => {
    expect(clipLineToArea([[-9.1, 38.5], [-8.95, 38.5], [-8.8, 38.5]], area)).toEqual([
      [[-9, 38.5], [-8.95, 38.5], [-8.9, 38.5]],
    ]);
  });
});
