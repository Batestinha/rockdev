import { describe, expect, it } from "vitest";
import type { RockdevTrailRoutingGraphDocumentV1 } from "@topomare/rockdev-contracts";
import { distanceFromPolylineMetres, routeTrailGraph } from "../src/trail-navigation.js";

const graph: RockdevTrailRoutingGraphDocumentV1 = {
  contract: "topomare.rockdev.trail-routing-graph.v1",
  graphVersion: "test",
  sourceSnapshot: "2026-08-29T00:00:00.000Z",
  nodes: [
    { id: 0, longitude: -8.98, latitude: 38.5 },
    { id: 1, longitude: -8.979, latitude: 38.5 },
    { id: 2, longitude: -8.978, latitude: 38.5 },
  ],
  edges: [
    { from: 0, to: 1, distanceMetres: 87, trailClass: "PATH", accessClass: "UNKNOWN", osmWayId: "1" },
    { from: 1, to: 2, distanceMetres: 87, trailClass: "TRACK", accessClass: "ALLOWED", osmWayId: "2" },
  ],
};

describe("offline trail navigation", () => {
  it("routes over directed physical segments and warns about unknown access", () => {
    const route = routeTrailGraph(graph, {
      start: [-8.98, 38.5],
      destination: [-8.9779, 38.5],
    });
    expect(route.trailDistanceMetres).toBe(174);
    expect(route.offTrailDistanceMetres).toBeGreaterThan(0);
    expect(route.warnings.join(" ")).toMatch(/unknown access/u);
  });

  it("does not reverse a one-direction graph edge", () => {
    expect(() => routeTrailGraph(graph, {
      start: [-8.978, 38.5],
      destination: [-8.98, 38.5],
    })).toThrow(/connected walking path/u);
  });

  it("measures off-route distance to line segments rather than sparse vertices", () => {
    expect(distanceFromPolylineMetres(
      [-8.979, 38.5001],
      [[-8.98, 38.5], [-8.978, 38.5]],
    )).toBeLessThan(12);
    expect(distanceFromPolylineMetres(
      [-8.979, 38.501],
      [[-8.98, 38.5], [-8.978, 38.5]],
    )).toBeGreaterThan(100);
  });
});
