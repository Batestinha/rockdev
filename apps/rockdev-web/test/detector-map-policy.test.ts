import type { RockdevDetectorCandidateMapItem } from "@topomare/rockdev-contracts";
import { describe, expect, it } from "vitest";
import { detectorCandidatesGeoJson } from "../src/detector-map-policy.js";

const base: Omit<
  RockdevDetectorCandidateMapItem,
  "candidateId" | "location" | "candidateKind" | "status"
> = {
  runId: "d978ecbc-4006-47f7-857e-e31aaf635072",
  detectorKind: "HEURISTIC_BOOTSTRAP",
  footprint: {
    type: "Polygon",
    coordinates: [[[-9, 38.5], [-8.99, 38.5], [-8.99, 38.51], [-9, 38.5]]],
  },
  heuristicScore: 0.7,
  ensembleScore: 0.7,
  reasonCodes: ["local-relief"],
  featureComplete: true,
  generatedAt: "2026-09-01T00:00:00.000Z",
};

describe("clustered detector candidate map policy", () => {
  it("retains distinct status styling and selected state without exposing hidden data", () => {
    const candidates: RockdevDetectorCandidateMapItem[] = [{
      ...base,
      candidateId: "260bfa35-2695-4ed8-a6a1-2761f4045ea0",
      location: { type: "Point", coordinates: [-8.98, 38.5] },
      candidateKind: "BOULDER_CLUSTER",
      status: "UNREVIEWED",
    }, {
      ...base,
      candidateId: "53e3f9e6-afcc-41b6-876e-f7719d7d4b22",
      location: { type: "Point", coordinates: [-8.99, 38.51] },
      candidateKind: "CLIFF_OUTCROP",
      status: "CLIFF_CONTEXT",
    }];
    const visible = detectorCandidatesGeoJson(candidates, candidates[1]!.candidateId);
    expect(visible.features).toHaveLength(2);
    expect(visible.features.map((feature) => feature.properties?.color)).toEqual([
      "#faad14", "#cf1322",
    ]);
    expect(visible.features.map((feature) => feature.properties?.selected)).toEqual([false, true]);
    expect(detectorCandidatesGeoJson(candidates, undefined, false).features).toEqual([]);
  });
});
