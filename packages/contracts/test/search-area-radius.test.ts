import { describe, expect, it } from "vitest";
import {
  RockdevPointPlaceProposalRequestSchema,
  RockdevContainerGeometryPreviewRequestSchema,
  RockdevSearchAreaRadiusCommitSchema,
  RockdevSearchAreaRadiusRequestSchema,
  SEARCH_AREA_RADIUS_DEFAULT_METRES,
} from "../src/index.js";

const mutationId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d02";
const location = { type: "Point" as const, coordinates: [-9.101, 38.44] as [number, number] };

describe("search area radius", () => {
  it("defaults a point-marked search area to 25 metres and keeps the chosen radius", () => {
    const omitted = RockdevPointPlaceProposalRequestSchema.parse({
      kind: "SEARCH_AREA", mutationId, name: "Look here", location,
    });
    expect(omitted.kind === "SEARCH_AREA" && omitted.radiusMetres).toBe(SEARCH_AREA_RADIUS_DEFAULT_METRES);
    const chosen = RockdevPointPlaceProposalRequestSchema.parse({
      kind: "SEARCH_AREA", mutationId, name: "Look here", location, radiusMetres: 80,
    });
    expect(chosen.kind === "SEARCH_AREA" && chosen.radiusMetres).toBe(80);
  });

  it("rejects a radius outside 5 to 500 metres and a radius on other place kinds", () => {
    for (const radiusMetres of [4, 501, 25.5]) {
      expect(RockdevPointPlaceProposalRequestSchema.safeParse({
        kind: "SEARCH_AREA", mutationId, name: "Look here", location, radiusMetres,
      }).success).toBe(false);
    }
    expect(RockdevPointPlaceProposalRequestSchema.safeParse({
      kind: "REGION", mutationId, name: "Look here", location, radiusMetres: 25,
    }).success).toBe(false);
    expect(RockdevSearchAreaRadiusRequestSchema.safeParse({
      mutationId, expectedAggregateRevision: 1, expectedGeometryRevision: 1, radiusMetres: 25,
    }).success).toBe(true);
  });

  it("keeps a radius commit distinct from a container geometry preview", () => {
    const placeId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d09";
    const commit = {
      operation: "SEARCH_AREA_RADIUS" as const, placeId, mutationId,
      expectedAggregateRevision: 2, expectedGeometryRevision: 3, radiusMetres: 40,
    };
    expect(RockdevSearchAreaRadiusCommitSchema.parse(commit)).toEqual(commit);
    expect(RockdevContainerGeometryPreviewRequestSchema.safeParse(commit).success).toBe(false);
    expect(RockdevSearchAreaRadiusCommitSchema.safeParse({
      mutationId, parentPlaceId: placeId, expectedParentAggregateRevision: 1,
      kind: "AREA", name: "Look here", basis: { mode: "PROVISIONAL", labelPoint: location, footprint: {
        type: "Polygon", coordinates: [[[-9.1, 38.4], [-9.1, 38.5], [-9.0, 38.5], [-9.1, 38.4]]],
      } },
    }).success).toBe(false);
  });
});
