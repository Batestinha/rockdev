import { describe, expect, it } from "vitest";
import {
  decodeRockdevTrailRoutingGraph,
  encodeRockdevTrailRoutingGraph,
  RockdevTrailRoutingGraphDocumentV1Schema,
} from "../src/index.js";

describe("trail routing protobuf", () => {
  it("round-trips a bounded directed physical-trail graph", () => {
    const graph = RockdevTrailRoutingGraphDocumentV1Schema.parse({
      contract: "topomare.rockdev.trail-routing-graph.v1",
      graphVersion: "arrabida-osm-2026-08-29",
      sourceSnapshot: "2026-08-29T00:00:00.000Z",
      nodes: [
        { id: 0, longitude: -8.98, latitude: 38.5 },
        { id: 1, longitude: -8.979, latitude: 38.501 },
      ],
      edges: [{
        from: 0, to: 1, distanceMetres: 141, trailClass: "PATH",
        accessClass: "UNKNOWN", osmWayId: "123", name: "Vale path",
      }],
    });
    expect(decodeRockdevTrailRoutingGraph(encodeRockdevTrailRoutingGraph(graph))).toEqual(graph);
  });

  it("rejects graph edges which reference absent nodes", () => {
    expect(() => RockdevTrailRoutingGraphDocumentV1Schema.parse({
      contract: "topomare.rockdev.trail-routing-graph.v1",
      graphVersion: "invalid",
      sourceSnapshot: "2026-08-29T00:00:00.000Z",
      nodes: [{ id: 0, longitude: -8.98, latitude: 38.5 }],
      edges: [{
        from: 0, to: 2, distanceMetres: 20, trailClass: "PATH",
        accessClass: "ALLOWED", osmWayId: "1",
      }],
    })).toThrow(/existing distinct nodes/u);
  });
});
