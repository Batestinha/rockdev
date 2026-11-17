import type { DiscoveryMapMarker } from "@topomare/rockdev-contracts";
import { describe, expect, it } from "vitest";
import { candidatesFromMapHits, detectorCandidatesGeoJson } from "../src/detector-map-policy.js";

const marker = (candidateKind: DiscoveryMapMarker["candidateKind"], status: DiscoveryMapMarker["status"], index: number): DiscoveryMapMarker => ({
  candidateId: `10000000-0000-4000-8000-00000000000${index}`, objectId: `20000000-0000-4000-8000-00000000000${index}`,
  location: { type: "Point", coordinates: [-9.1, 38.44] }, candidateKind, status,
  score: .7, modalities: ["LIDAR", "VISUAL"], geologicalDecision: "NO_VETO",
});
describe("discovery candidate map presentation", () => {
  it("keeps artwork and ring colour separate from review state and selection", () => {
    const candidates = [marker("BOULDER", "UNREVIEWED", 1), marker("CLIFF_TO_APRON", "BUSTED", 2), marker("BOULDER", "DEVELOPMENT_STARTED", 3)];
    const collection = detectorCandidatesGeoJson(candidates, candidates[1]!.candidateId);
    expect(collection.features).toHaveLength(3);
    expect(collection.features.map(feature => feature.properties?.iconId)).toEqual([
      "rockdev-discovery-MACHINE_BOULDER-UNREVIEWED","rockdev-discovery-ROCKFALL_RECEIVING-BUSTED","rockdev-discovery-MACHINE_BOULDER-DEVELOPMENT_STARTED"]);
    expect(collection.features.map(feature => feature.properties?.selected)).toEqual([false,true,false]);
    expect(collection.features.map(feature => feature.properties?.color)).toEqual(["#1766b4","#b5470b","#1766b4"]);
    expect(collection.features.map(feature => feature.properties?.reviewColor)).toEqual(["#e8930c","#737373","#5278A7"]);
    expect(collection.features[0]!.properties).toMatchObject({score:.7,modalities:"LIDAR · VISUAL",geologicalDecision:"NO_VETO"});
    expect(detectorCandidatesGeoJson(candidates, undefined, false).features).toEqual([]);
  });
  it("draws every direct candidate as a boulder and each area type with its own artwork", () => {
    const area = (areaType: NonNullable<DiscoveryMapMarker["areaType"]>, index: number) => ({ ...marker("SCOUTING_AREA", "UNREVIEWED", index), areaType });
    const candidates = [marker("CLIMBING_FEATURE", "UNREVIEWED", 1), { ...marker("BOULDER", "UNREVIEWED", 2), pipeline: "ESPELEO_PT" as const },
      area("COMPLEX_CLUSTER", 3), area("ROCKFALL_RECEIVING", 4), area("EXPOSED_BEDROCK", 5)];
    expect(detectorCandidatesGeoJson(candidates).features.map(feature => feature.properties?.artwork))
      .toEqual(["MACHINE_BOULDER","MACHINE_BOULDER","COMPLEX_CLUSTER","ROCKFALL_RECEIVING","EXPOSED_BEDROCK"]);
    expect(detectorCandidatesGeoJson(candidates).features[1]!.properties?.pipeline).toBe("ESPELEO_PT");
  });
  it("retains overlapping predictions with different identities and selects each ID once", () => {
    const candidates = [marker("BOULDER", "UNREVIEWED", 1), marker("BOULDER", "UNREVIEWED", 2)];
    const hits = [{ properties: { id: candidates[1]!.candidateId } }, { properties: { id: candidates[0]!.candidateId } },
      { properties: { id: candidates[0]!.candidateId } }, { properties: { id: "not-loaded" } }];
    expect(candidatesFromMapHits(candidates, hits)).toEqual(candidates);
    expect(detectorCandidatesGeoJson(candidates).features.map(feature => feature.geometry)).toEqual(candidates.map(candidate => candidate.location));
  });
});
