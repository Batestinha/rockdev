import type { DiscoveryMapMarker } from "@topomare/rockdev-contracts";
import { describe, expect, it } from "vitest";
import { candidatesFromMapHits, detectorCandidatesGeoJson } from "../src/detector-map-policy.js";

const marker = (candidateKind: DiscoveryMapMarker["candidateKind"], status: DiscoveryMapMarker["status"], index: number): DiscoveryMapMarker => ({
  candidateId: `10000000-0000-4000-8000-00000000000${index}`, objectId: `20000000-0000-4000-8000-00000000000${index}`,
  location: { type: "Point", coordinates: [-9.1, 38.44] }, candidateKind, status,
  score: .7, modalities: ["LIDAR", "VISUAL"], geologicalDecision: "NO_VETO",
});
describe("discovery candidate map presentation", () => {
  it("keeps kind color and shape separate from review state and selection", () => {
    const candidates = [marker("BOULDER", "UNREVIEWED", 1), marker("CLIFF_TO_APRON", "BUSTED", 2), marker("LOW_CLIFF", "POTENTIAL_UNVISITED", 3)];
    const collection = detectorCandidatesGeoJson(candidates, candidates[1]!.candidateId);
    expect(collection.features).toHaveLength(3);
    expect(new Set(collection.features.map(feature => feature.properties?.iconId)).size).toBe(3);
    expect(collection.features.map(feature => feature.properties?.selected)).toEqual([false,true,false]);
    expect(collection.features.map(feature => feature.properties?.color)).toEqual(["#1766b4","#007b82","#7046a8"]);
    expect(collection.features.map(feature => feature.properties?.reviewColor)).toEqual(["#faad14","#737373","#1677ff"]);
    expect(collection.features[0]!.properties).toMatchObject({score:.7,modalities:"LIDAR · VISUAL",geologicalDecision:"NO_VETO"});
    expect(detectorCandidatesGeoJson(candidates, undefined, false).features).toEqual([]);
  });
  it("retains overlapping predictions of different kinds and selects each ID once", () => {
    const candidates = [marker("BOULDER", "UNREVIEWED", 1), marker("LOW_CLIFF", "UNREVIEWED", 2)];
    const hits = [{ properties: { id: candidates[1]!.candidateId } }, { properties: { id: candidates[0]!.candidateId } },
      { properties: { id: candidates[0]!.candidateId } }, { properties: { id: "not-loaded" } }];
    expect(candidatesFromMapHits(candidates, hits)).toEqual(candidates);
    expect(detectorCandidatesGeoJson(candidates).features.map(feature => feature.geometry)).toEqual(candidates.map(candidate => candidate.location));
  });
});
